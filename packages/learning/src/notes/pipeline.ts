import type { z } from "zod";
import { NoteSectionSchema, NotesOutlineSchema, NotesSchema, type NoteSection, type NotesOutline } from "../agents";
import { runAgent, type Env, type Scope } from "../env";
import type { NoteHit } from "../materials/prompts";
import { emitStage } from "../run-trace";
import { NOTES_EDITOR_ROLE, NOTES_PLANNER_ROLE, tierForRole } from "../tier-routing";
import type { NotesBundle } from "./bundle";
import { groundedNotesPrompt, notesEditorPrompt, notesPlannerPrompt, sectionWriterPrompt, type DraftSection } from "./prompts";
import { NOTES_ROLE } from "./quota";

export { MAX_NOTE_WRITERS } from "../agents";
export { NOTES_EDITOR_ROLE, NOTES_PLANNER_ROLE };
export const NOTES_WRITER_ROLE = "notes.writer";

/** Run-event stage codes (counts only; the screen turns them into plain language). */
const STAGE_NOTES = "notes";
const STAGE_SECTION = "notes_section";
const STAGE_PLAN = "notes_plan";
const STAGE_FALLBACK = "notes_fallback";

type Section = NotesOutline["sections"][number];
type NotesOutput = z.output<typeof NotesSchema>;

/** A writer that produced nothing: the model failed or the budget ran out (`error` absent), or the call threw. */
interface MissingSection {
  slice: Section;
  error?: unknown;
}

type Written = { ok: true; value: DraftSection } | ({ ok: false } & MissingSection);

/**
 * Writes one note with sub-agents (D-39): a planner fixes the outline, up to three writers draft one section each in
 * parallel, and an editor merges the drafts into the note the existing checks then run on. Every call goes through
 * `runAgent`, so all of them share the job's credit hold and token budget.
 *
 * A failed writer means fewer sections and the editor is told which ones are missing. When there is no outline, or no
 * section was written, the single teacher call writes the note as it did before sub-agents. Null means the editor
 * failed (or the budget ran out), so the caller saves its fallback note. `traceId` goes on the final call, which is
 * the one the note quota counted.
 */
export async function writeNote(
  env: Env,
  scope: Scope,
  bundle: NotesBundle,
  hits: readonly NoteHit[],
  traceId: string,
): Promise<NotesOutput | null> {
  const inputReference = `concept:${bundle.concept.id}`;
  const finalEnv: Env = { ...env, newId: () => traceId };
  const single = (): Promise<NotesOutput | null> =>
    runAgent(finalEnv, scope, { tier: "standard", role: NOTES_ROLE, ...groundedNotesPrompt(bundle, hits), schema: NotesSchema, inputReference });

  return emitStage(
    scope.trace,
    STAGE_NOTES,
    1,
    async (stepId) => {
      const planned = await emitStage(
        scope.trace,
        STAGE_PLAN,
        1,
        () =>
          runAgent(env, scope, {
            tier: tierForRole(NOTES_PLANNER_ROLE, undefined) ?? "reasoning",
            role: NOTES_PLANNER_ROLE,
            ...notesPlannerPrompt(bundle, hits),
            schema: NotesOutlineSchema,
            inputReference,
          }),
        (out) => ({ passed: out === null ? 0 : 1, ok: out !== null }),
        stepId,
      );
      const sections = planned?.result.sections.filter((s) => s.heading.trim() !== "" && s.covers.trim() !== "") ?? [];
      // The single call is the fallback: say so in the run events, with counts only (sections written of sections planned, both 0 when there was no outline).
      const fallback = (written: number): Promise<NotesOutput | null> =>
        emitStage(scope.trace, STAGE_FALLBACK, sections.length, single, (note) => ({ passed: written, total: sections.length, ok: note !== null }), stepId);
      if (planned === null || sections.length === 0) return fallback(0);
      const outline: NotesOutline = { sections };

      const written = await Promise.all(sections.map((slice) => writeSection(env, scope, bundle, hits, slice, stepId, inputReference)));
      const drafts = written.flatMap((w) => (w.ok ? [w.value] : []));
      const missing = written.flatMap((w) => (w.ok ? [] : [w]));
      const thrown = missing.find((m) => m.error !== undefined);
      if (drafts.length === 0 && thrown !== undefined) {
        // Every writer failed and one threw: a bug or an outage, so it is raised. Like a failed stage in `emitStage`, it
        // goes up the stack once and is not also sent to `onError` (other writers' errors are still reported).
        for (const m of missing) if (m.error !== undefined && m !== thrown) scope.trace?.onError(m.error);
        throw thrown.error;
      }
      for (const m of missing) if (m.error !== undefined) scope.trace?.onError(m.error);
      if (drafts.length === 0) return fallback(0);

      return runAgent(finalEnv, scope, {
        tier: tierForRole(NOTES_EDITOR_ROLE, undefined) ?? "reasoning",
        role: NOTES_EDITOR_ROLE,
        ...notesEditorPrompt(bundle, hits, outline, drafts, missing.map((m) => m.slice.heading)),
        schema: NotesSchema,
        inputReference,
      });
    },
    (note) => ({ passed: note === null ? 0 : 1, ok: note !== null }),
  );
}

/** One writer, nested under the notes step. It never throws: a thrown error is captured and handed back to the caller. */
async function writeSection(
  env: Env,
  scope: Scope,
  bundle: NotesBundle,
  hits: readonly NoteHit[],
  slice: Section,
  parentId: string,
  inputReference: string,
): Promise<Written> {
  try {
    const draft: { result: NoteSection } | null = await emitStage(
      scope.trace,
      STAGE_SECTION,
      1,
      () =>
        runAgent(env, scope, {
          tier: "standard",
          role: NOTES_WRITER_ROLE,
          ...sectionWriterPrompt(bundle.concept.name, slice, hits),
          schema: NoteSectionSchema,
          inputReference,
        }),
      (out) => ({ passed: out === null ? 0 : 1, ok: out !== null }),
      parentId,
    );
    return draft === null ? { ok: false, slice } : { ok: true, value: { slice, draft: draft.result } };
  } catch (error) {
    return { ok: false, slice, error };
  }
}

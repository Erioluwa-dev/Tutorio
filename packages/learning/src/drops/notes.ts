import { createHash } from "node:crypto";
import type { Citation, ModuleSheetContent } from "@tutorio/core";
import {
  answeredModuleQuestions,
  getDropAnalysis,
  getModuleCurriculum,
  listAcceptedDropTopics,
  listDropGroundingChunks,
  listVisibleExtraQuestions,
  loadCurriculum,
  type ClassDropRow,
  type DropGroundingChunk,
  type Db,
} from "@tutorio/db";
import { DONT_KNOW_RESPONSE } from "../content";
import { leakTargets, type LeakTarget } from "../notes/leak";
import type { z } from "zod";
import { NoteSectionSchema, NotesOutlineSchema, type NoteSection, type NotesOutline } from "../agents";
import { runAgent, type Env, type Scope } from "../env";
import { fenceNotes, type NoteHit } from "../materials/prompts";
import { NOTES_EDITOR_ROLE, NOTES_PLANNER_ROLE, NOTES_WRITER_ROLE } from "../notes/pipeline";
import { DATA_RULE, SheetSchema } from "../notes/prompts";
import { SHEET_ROLE } from "../notes/quota";
import { fence, type Prompt } from "../prompts";
import { emitStage } from "../run-trace";
import { tierForRole } from "../tier-routing";

/** Where points go that the class material does not support. Reserved: a model-made section may not use it. */
export const NOT_IN_CLASS_HEADING = "Not in your class material";

/** The same JSON as a module sheet, so one schema and one scrub serve both. */
export const DropNotesSchema = SheetSchema;
export type DropNotesOutput = z.output<typeof DropNotesSchema>["result"];

const STAGE_NOTES = "notes";
const STAGE_SECTION = "notes_section";
const STAGE_PLAN = "notes_plan";
const STAGE_FALLBACK = "notes_fallback";

/** Keeps every prompt inside the roles' input caps: about 6k tokens of class material in total. */
const GROUP_CHARS = 6_000;
const TOTAL_CHARS = 20_000;

export interface DropSources {
  /** What the models see, numbered by position: hit i is citation n = i + 1. */
  hits: NoteHit[];
  refs: Citation[];
  /** Null when the drop has no readable passages. */
  fingerprint: string | null;
}

/**
 * One citation per file and chunk origin, so "picture 4" and the description of a figure inside it are two different
 * sources (the second is labelled as AI-made). A pasted-text file has no picture number.
 */
export function dropSources(takenOn: string, chunks: readonly DropGroundingChunk[]): DropSources {
  const groups = new Map<string, { chunks: DropGroundingChunk[] }>();
  for (const chunk of chunks) {
    const key = `${chunk.uploadId}:${chunk.origin}`;
    const group = groups.get(key);
    if (group === undefined) groups.set(key, { chunks: [chunk] });
    else group.chunks.push(chunk);
  }
  const hits: NoteHit[] = [];
  const refs: Citation[] = [];
  let used = 0;
  for (const { chunks: members } of groups.values()) {
    const first = members[0];
    if (first === undefined || used >= TOTAL_CHARS) continue;
    const text = members.map((m) => m.text).join("\n\n").slice(0, Math.min(GROUP_CHARS, TOTAL_CHARS - used));
    used += text.length;
    hits.push({ fileName: first.fileName, text });
    refs.push({
      n: refs.length + 1,
      uploadId: first.uploadId,
      fileName: first.fileName,
      pageFrom: null,
      pageTo: null,
      passage: first.position + 1,
      ...(first.origin === "text" ? {} : { origin: first.origin }),
      classOn: takenOn,
      ...(first.mimeType === "text/plain" ? {} : { picture: first.dropPosition + 1 }),
    });
  }
  const fingerprint = chunks.length === 0 ? null : createHash("sha256").update(JSON.stringify([chunks.map((c) => c.chunkId), hits, refs])).digest("hex");
  return { hits, refs, fingerprint };
}

export interface DropNotesInput {
  dropId: string;
  title: string;
  takenOn: string;
  concepts: readonly { id: string; name: string; description: string }[];
  fingerprint: string | null;
}

/** Changes whenever the drop, what it covers or its material changes: the stored notes are then out of date. */
export function dropNotesHash(input: DropNotesInput): string {
  const concepts = input.concepts.map((c) => [c.id, c.name]).sort((a, b) => String(a[0]).localeCompare(String(b[0])));
  return createHash("sha256").update(JSON.stringify([input.dropId, input.title, input.takenOn, concepts, input.fingerprint])).digest("hex");
}

/**
 * Code, not the model, decides what counts as class material. A point stays in a section only when it cites a source
 * the drop really has; everything else, and everything a model put under the reserved heading, moves into one last
 * section with its citations stripped so it can never look like it came from class.
 */
export function enforceProvenance(
  content: { title: string; sections: { heading: string; points: { text: string; cite: number[] }[] }[]; selfCheck: string[] },
  refs: readonly Citation[],
): ModuleSheetContent {
  const allowed = new Set(refs.map((ref) => ref.n));
  const reserved = NOT_IN_CLASS_HEADING.toLowerCase();
  const moved: { text: string; cite: number[] }[] = [];
  const used = new Set<number>();
  const sections = content.sections.flatMap((section) => {
    const kept: { text: string; cite: number[] }[] = [];
    const isReserved = section.heading.trim().toLowerCase() === reserved;
    for (const point of section.points) {
      const cite = [...new Set(point.cite)].filter((n) => allowed.has(n));
      if (isReserved || cite.length === 0) moved.push({ text: point.text, cite: [] });
      else {
        for (const n of cite) used.add(n);
        kept.push({ text: point.text, cite });
      }
    }
    return kept.length === 0 ? [] : [{ heading: section.heading, points: kept }];
  });
  if (moved.length > 0) sections.push({ heading: NOT_IN_CLASS_HEADING, points: moved });
  return { title: content.title, sections, selfCheck: content.selfCheck, citations: refs.filter((ref) => used.has(ref.n)), fallback: false };
}

type Section = NotesOutline["sections"][number];

const conceptsFence = (concepts: DropNotesInput["concepts"]): string =>
  fence("class-topics", concepts.map((c) => (c.description === "" ? c.name : `${c.name}\n${c.description}`)).join("\n\n"));

const CITE_RULE = "Every point must be something the class material says. In a point's cite array list only the numbers of the excerpts that say it. A point from your own knowledge gets an empty cite array and is shown separately as not from class, so keep those few and short.";

function plannerPrompt(input: DropNotesInput, hits: readonly NoteHit[]): Prompt {
  return {
    system: [
      "You plan a student's notes for one class they attended. You write only the outline; other writers write the sections and an editor merges them.",
      "Plan between one and three sections that follow what the class material covers, from familiar ideas to technical ones, with no overlap.",
      "For each section give: heading; covers (the one idea it explains, in one sentence); terms (every technical term it may use); notation (every symbol it may use, with its meaning).",
      `Never use the heading "${NOT_IN_CLASS_HEADING}".`,
      DATA_RULE,
      "Respond only with the requested JSON object. Use empty arrays for unused metadata.",
    ].join("\n"),
    user: [fence("class-title", input.title), conceptsFence(input.concepts), fenceNotes(hits)].join("\n\n"),
  };
}

function writerPrompt(slice: Section, hits: readonly NoteHit[]): Prompt {
  return {
    system: [
      "You write one section of a student's notes on a class they attended. Another writer handles every other section.",
      "Write only what this section covers, using the listed terms and notation exactly as given.",
      "Base the section on the class excerpts, paraphrasing them. After each claim add a reference as a space followed by [n], using only the excerpt numbers provided. Leave a claim out rather than state it without an excerpt.",
      "explanation: the section's prose. key_ideas: 1 to 3 clear points from it.",
      DATA_RULE,
      "Respond only with the requested JSON object.",
    ].join("\n"),
    user: [
      fence("section-outline", [
        `Heading: ${slice.heading}`,
        `Covers: ${slice.covers}`,
        `Terms: ${slice.terms.length === 0 ? "none" : slice.terms.join("; ")}`,
        `Notation: ${slice.notation.length === 0 ? "none" : slice.notation.join("; ")}`,
      ].join("\n")),
      fenceNotes(hits),
    ].join("\n\n"),
  };
}

const NOTES_SYSTEM = [
  "Write concise study notes for one class the student attended, from the class excerpts. Paraphrase them and keep each point short.",
  "Order each section from familiar ideas to technical ones. Wrap code and formulas in backticks.",
  CITE_RULE,
  `Never use the heading "${NOT_IN_CLASS_HEADING}" yourself.`,
  "Keep self_check questions generic. Return the requested JSON object. Use empty strings or arrays for unused metadata.",
  DATA_RULE,
].join("\n");

function singlePrompt(input: DropNotesInput, hits: readonly NoteHit[]): Prompt {
  return { system: NOTES_SYSTEM, user: [fence("class-title", input.title), conceptsFence(input.concepts), fenceNotes(hits)].join("\n\n") };
}

function editorPrompt(input: DropNotesInput, hits: readonly NoteHit[], outline: NotesOutline, drafts: readonly { slice: Section; draft: NoteSection }[], missing: readonly string[]): Prompt {
  const outlineText = outline.sections.map((s) => `${s.heading}: ${s.covers}`).join("\n");
  const draftText = drafts
    .map((d) => `Section: ${d.slice.heading}\n${d.draft.explanation}\nKey ideas:\n${d.draft.key_ideas.map((k) => `- ${k}`).join("\n")}`)
    .join("\n\n");
  return {
    system: NOTES_SYSTEM + "\n" + [
      "You are the editor. The section drafts below were written separately; merge them into the one set of notes described above.",
      "Remove repetition and keep one voice. Turn the [n] references in the drafts into each point's cite array. Do not write the missing sections from nothing.",
    ].join("\n"),
    user: [
      fence("class-title", input.title),
      conceptsFence(input.concepts),
      fenceNotes(hits),
      fence("outline", outlineText),
      fence("section-drafts", draftText),
      missing.length === 0 ? "Sections not written: none." : "Sections not written (no draft exists for them):\n" + fence("missing-sections", missing.join("\n")),
    ].join("\n\n"),
  };
}

/** A writer that produced nothing: the model failed or the budget ran out (`error` absent), or the call threw. */
interface Missing {
  slice: Section;
  error?: unknown;
}
type Written = { ok: true; value: { slice: Section; draft: NoteSection } } | ({ ok: false } & Missing);

/**
 * The A-010 pipeline over a class drop: a planner on the reasoning tier, up to three writers, an editor on the
 * reasoning tier, and a single call when there is no outline or no draft. Every prompt holds only this drop's material
 * (fenced) and its topics. Null means the final call failed or the budget ran out.
 */
export async function writeDropNotes(env: Env, scope: Scope, input: DropNotesInput, hits: readonly NoteHit[], traceId: string): Promise<DropNotesOutput | null> {
  const inputReference = `drop:${input.dropId}`;
  const finalEnv: Env = { ...env, newId: () => traceId };
  const single = async (): Promise<DropNotesOutput | null> =>
    (await runAgent(finalEnv, scope, { tier: "standard", role: SHEET_ROLE, ...singlePrompt(input, hits), schema: DropNotesSchema, inputReference }))?.result ?? null;

  return emitStage(
    scope.trace,
    STAGE_NOTES,
    1,
    async (stepId) => {
      const planned = await emitStage(
        scope.trace,
        STAGE_PLAN,
        1,
        () => runAgent(env, scope, { tier: tierForRole(NOTES_PLANNER_ROLE, undefined) ?? "reasoning", role: NOTES_PLANNER_ROLE, ...plannerPrompt(input, hits), schema: NotesOutlineSchema, inputReference }),
        (out) => ({ passed: out === null ? 0 : 1, ok: out !== null }),
        stepId,
      );
      const sections = planned?.result.sections.filter((s) => s.heading.trim() !== "" && s.covers.trim() !== "") ?? [];
      const fallback = (written: number): Promise<DropNotesOutput | null> =>
        emitStage(scope.trace, STAGE_FALLBACK, sections.length, single, (note) => ({ passed: written, total: sections.length, ok: note !== null }), stepId);
      if (planned === null || sections.length === 0) return fallback(0);
      const outline: NotesOutline = { sections };

      const written: Written[] = await Promise.all(sections.map(async (slice): Promise<Written> => {
        try {
          const draft = await emitStage(
            scope.trace,
            STAGE_SECTION,
            1,
            () => runAgent(env, scope, { tier: "standard", role: NOTES_WRITER_ROLE, ...writerPrompt(slice, hits), schema: NoteSectionSchema, inputReference }),
            (out) => ({ passed: out === null ? 0 : 1, ok: out !== null }),
            stepId,
          );
          return draft === null ? { ok: false, slice } : { ok: true, value: { slice, draft: draft.result } };
        } catch (error) {
          return { ok: false, slice, error };
        }
      }));
      const drafts = written.flatMap((w) => (w.ok ? [w.value] : []));
      const missing = written.flatMap((w) => (w.ok ? [] : [w]));
      const thrown = missing.find((m) => m.error !== undefined);
      if (drafts.length === 0 && thrown !== undefined) {
        // Like A-010: a total outage or bug is raised once; the other writers' errors are still reported.
        for (const m of missing) if (m.error !== undefined && m !== thrown) scope.trace?.onError(m.error);
        throw thrown.error;
      }
      for (const m of missing) if (m.error !== undefined) scope.trace?.onError(m.error);
      if (drafts.length === 0) return fallback(0);

      const edited = await runAgent(finalEnv, scope, {
        tier: tierForRole(NOTES_EDITOR_ROLE, undefined) ?? "reasoning",
        role: NOTES_EDITOR_ROLE,
        ...editorPrompt(input, hits, outline, drafts, missing.map((m) => m.slice.heading)),
        schema: DropNotesSchema,
        inputReference,
      });
      return edited?.result ?? null;
    },
    (note) => ({ passed: note === null ? 0 : 1, ok: note !== null }),
  );
}

export interface PreparedDrop {
  input: DropNotesInput;
  sources: DropSources;
  hash: string;
}

/** What one drop's notes are built from: the concepts it covers, the topics the student accepted, and its own passages. */
export async function prepareDropNotes(db: Db, userId: string, drop: ClassDropRow): Promise<PreparedDrop | null> {
  const analysis = await getDropAnalysis(db, userId, drop.id);
  if (analysis === null) return null;
  const accepted = await listAcceptedDropTopics(db, userId, drop.id);
  const concepts = [
    ...analysis.concepts.filter((c) => c.role === "covered").map((c) => ({ id: c.conceptId, name: c.name, description: c.description })),
    // An accepted topic is the student's own words about their class, so it has no separate description.
    ...accepted.map((t) => ({ id: t.conceptId, name: t.name, description: "" })),
  ];
  const sources = dropSources(drop.takenOn, await listDropGroundingChunks(db, userId, drop.id));
  const input: DropNotesInput = { dropId: drop.id, title: drop.title, takenOn: drop.takenOn, concepts, fingerprint: sources.fingerprint };
  return { input, sources, hash: dropNotesHash(input) };
}

/** The same answer checks as module sheets: unanswered questions of the module's course must not leak into notes. */
export async function dropLeakTargets(db: Db, userId: string, moduleId: string): Promise<LeakTarget[]> {
  const link = await getModuleCurriculum(db, moduleId);
  const curriculum = link === null ? null : await loadCurriculum(db, link.slug);
  if (curriculum === null) return [];
  const [answered, extra] = await Promise.all([
    answeredModuleQuestions(db, userId, curriculum.id, DONT_KNOW_RESPONSE),
    listVisibleExtraQuestions(db, userId, curriculum.id),
  ]);
  return leakTargets([...curriculum.questions, ...extra].filter((q) => !answered.has(q.id)), { includeRubrics: true });
}

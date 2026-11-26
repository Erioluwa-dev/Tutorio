import { createHash } from "node:crypto";
import {
  NOTE_CAPS,
  StudyNoteContentSchema,
  codeVisualRequest,
  countsAsEvidence,
  visualFromTeacher,
  visualProblems,
  type Concept,
  type Curriculum,
  type StudyNoteContent,
  type VisualSpec,
} from "@tutorio/core";
import {
  getStudyNote,
  listMasteryAttempts,
  listStudentMisconceptions,
  listVisibleExtraQuestions,
  pruneStudyNoteCitations,
  upsertStudyNote,
  type StudyNoteRow,
} from "@tutorio/db";
import { NotesSchema } from "../agents";
import { runAgent, type Env, type Scope } from "../env";
import { masteryMap, seenQuestions } from "../progress";
import { notesBundle } from "./bundle";
import { applyNoteCitations, stripNoteMarkers } from "./citations";
import { conceptGrounding, liveCitations, type Grounding } from "./grounding";
import { leakTargets, scrubNote } from "./leak";
import { groundedNotesPrompt } from "./prompts";
import { NOTES_ROLE, reserveNotesCall } from "./quota";
import { traceVisual } from "./trace";
import { workedExample } from "./worked-example";

export { NOTES_ROLE } from "./quota";

export const NOTES_ACCESS_STATES = ["DEVELOPING", "PROFICIENT", "MASTERED", "REGRESSED"] as const;

export function groundedHash(
  curriculumVersion: string,
  conceptId: string,
  questionIds: readonly string[],
  misconceptionIds: readonly string[],
  excerpts: string | null,
): string {
  const inputs = [curriculumVersion, conceptId, [...questionIds].sort(), [...misconceptionIds].sort()];
  return createHash("sha256")
    .update(JSON.stringify(excerpts === null ? inputs : [...inputs, excerpts]), "utf8")
    .digest("hex");
}

async function evidenceFor(env: Env, userId: string, concept: Concept, now: Date): Promise<StudyNoteContent["evidence"]> {
  const attempts = await listMasteryAttempts(env.db, userId, concept.id);
  const counted = attempts.filter(countsAsEvidence);
  const correct = counted.filter((a) => a.outcome === "correct");
  const states = await masteryMap(env.db, userId);
  const active = (await listStudentMisconceptions(env.db, userId)).filter((m) => m.status === "active" && m.conceptId === concept.id).length;
  const last = attempts.at(-1);
  return {
    masteryState: states[concept.id] ?? "UNKNOWN",
    attemptsCounted: counted.length,
    correct: correct.length,
    independentCorrect: correct.filter((a) => a.max_hint_level <= 1).length,
    transferCorrect: correct.filter((a) => a.is_transfer).length,
    lastAttemptAt: last === undefined ? null : last.created_at,
    activeMisconceptions: active,
    asOf: now.toISOString(),
  };
}

function fallbackContent(
  curriculum: Curriculum,
  concept: Concept,
  evidence: StudyNoteContent["evidence"],
  pitfalls: StudyNoteContent["pitfalls"],
): Extract<StudyNoteContent, { schemaVersion: 2 }> {
  return {
    schemaVersion: 2,
    citations: [],
    tldr: concept.description.slice(0, NOTE_CAPS.tldr),
    keyIdeas: [],
    workedExample: null,
    pitfalls: pitfalls.slice(0, NOTE_CAPS.pitfallsMax),
    tryNext: null,
    evidence,
    sources: {
      curriculumVersion: curriculum.version,
      questionIds: [],
      misconceptionIds: curriculum.misconceptions.filter((m) => m.concept_id === concept.id).map((m) => m.id),
    },
    fallback: true,
  };
}

export interface BuiltNote {
  id: string;
  updatedAt: string;
  content: StudyNoteContent;
  visual: VisualSpec | null;
  cached: boolean;
  outOfDate: boolean;
}

type NoteBuildResult =
  | { ok: true; note: BuiltNote }
  | { ok: false; code: "notes_locked" | "notes_limit" | "generation_failed" };

async function refreshNoteCitations(env: Env, stored: StudyNoteRow): Promise<StudyNoteContent> {
  const content = stored.content;
  if (content.schemaVersion === 1 || content.citations.length === 0) return content;
  const live = await liveCitations(env, stored.userId, content.citations);
  if (live === content.citations) return content;
  const cleaned = applyNoteCitations(content, live);
  await pruneStudyNoteCitations(env.db, stored, cleaned);
  return cleaned;
}

/** Refresh evidence and remove deleted sources from every cached read, without spending model quota. */
export async function refreshNoteEvidence(
  env: Env,
  stored: StudyNoteRow,
  concept: Concept,
  hash: string,
  now = env.now(),
): Promise<Pick<BuiltNote, "content" | "outOfDate">> {
  const content = await refreshNoteCitations(env, stored);
  const evidence = await evidenceFor(env, stored.userId, concept, now);
  return { content: { ...content, evidence }, outOfDate: stored.groundedHash !== hash || content !== stored.content };
}

export async function currentHash(
  env: Env,
  userId: string,
  curriculum: Curriculum,
  concept: Concept,
  courseId: string,
  grounding?: Grounding,
): Promise<string> {
  const verifiedIds = curriculum.questions
    .filter(
      (q) =>
        q.concept_ids.includes(concept.id) &&
        q.verification_tier !== undefined &&
        q.verification_tier !== "unverified",
    )
    .map((q) => q.id);
  const catalogIds = curriculum.misconceptions.filter((m) => m.concept_id === concept.id).map((m) => m.id);
  const activeIds = (await listStudentMisconceptions(env.db, userId))
    .filter((m) => m.status === "active" && m.conceptId === concept.id)
    .map((m) => m.misconceptionTypeId);
  const source = grounding ?? await conceptGrounding(env, userId, courseId, concept);
  return groundedHash(curriculum.version, concept.id, verifiedIds, [...catalogIds, ...activeIds], source.fingerprint);
}

export async function buildNote(
  env: Env,
  scope: Scope,
  curriculum: Curriculum,
  concept: Concept,
  courseId: string,
  force: boolean,
): Promise<NoteBuildResult> {
  const now = env.now();
  const bundle = await notesBundle(env, scope, curriculum, concept);
  if (!NOTES_ACCESS_STATES.includes(bundle.masteryState as (typeof NOTES_ACCESS_STATES)[number])) {
    return { ok: false, code: "notes_locked" };
  }
  const questionIds = bundle.examples.map((e) => e.id);
  const catalogIds = bundle.misconceptions.map((m) => m.id);
  const stored = await getStudyNote(env.db, scope.userId, concept.id, courseId);
  const cachedNote = async (row: StudyNoteRow): Promise<BuiltNote> => {
    const hash = await currentHash(env, scope.userId, curriculum, concept, courseId);
    const refreshed = await refreshNoteEvidence(env, row, concept, hash);
    return { ...refreshed, id: row.id, updatedAt: row.updatedAt.toISOString(), visual: row.visual, cached: true };
  };
  if (stored !== null && !force && !stored.content.fallback) {
    return { ok: true, note: await cachedNote(stored) };
  }
  const reservation = await reserveNotesCall(env, scope.userId, now);
  if (reservation === null) {
    if (stored !== null && !force) return { ok: true, note: await cachedNote(stored) };
    return { ok: false, code: "notes_limit" };
  }
  const { traceId, buildOrder } = reservation;
  const grounding = await conceptGrounding(env, scope.userId, courseId, concept);
  const hash = await currentHash(env, scope.userId, curriculum, concept, courseId, grounding);

  const completed = async (row: StudyNoteRow): Promise<NoteBuildResult> => {
    if (row.buildOrder !== buildOrder) return { ok: true, note: await cachedNote(row) };
    const content = await refreshNoteCitations(env, row);
    return { ok: true, note: {
      id: row.id, updatedAt: row.updatedAt.toISOString(),
      content, visual: row.visual, cached: false, outOfDate: content !== row.content,
    } };
  };

  const evidence = await evidenceFor(env, scope.userId, concept, now);
  const catalogPitfalls = bundle.misconceptions.map((m) => ({
    misconceptionId: m.id,
    text: m.description.slice(0, NOTE_CAPS.pitfall),
  }));
  const saveFallback = async (): Promise<NoteBuildResult> => {
    if (stored !== null && !stored.content.fallback) {
      const current = await getStudyNote(env.db, scope.userId, concept.id, courseId);
      return current !== null && !current.content.fallback && current.buildOrder > buildOrder
        ? completed(current)
        : { ok: false, code: "generation_failed" };
    }
    const content = fallbackContent(curriculum, concept, evidence, catalogPitfalls);
    const saved = await upsertStudyNote(
      env.db,
      scope.userId,
      { conceptId: concept.id, courseId, content, visual: null, groundedHash: hash, model: null, traceId, buildOrder },
      now,
    );
    if (!saved.content.fallback && saved.buildOrder <= buildOrder) return { ok: false, code: "generation_failed" };
    return completed(saved);
  };
  const out = await runAgent({ ...env, newId: () => traceId }, scope, {
    tier: "standard",
    role: NOTES_ROLE,
    ...groundedNotesPrompt(bundle, grounding.hits),
    schema: NotesSchema,
    inputReference: `concept:${concept.id}`,
  });
  if (out === null) {
    return saveFallback();
  }

  const withoutCitation = grounding.refs.length === 0 ? (s: string) => s : stripNoteMarkers;
  const example = await workedExample(env, scope, bundle, {
    source_question_id: out.result.source_question_id,
    worked_example_prompt: withoutCitation(out.result.worked_example_prompt),
    worked_example_answer: withoutCitation(out.result.worked_example_answer),
    worked_example_steps: out.result.worked_example_steps,
  });

  let visual: VisualSpec | null = visualFromTeacher(out.result.visual);
  const codeRequest = codeVisualRequest(out.result.visual);
  if (codeRequest !== null && env.codeRunner !== null) {
    const q = curriculum.questions.find((x) => x.id === codeRequest.sourceQuestionId);
    const pooled = bundle.examples.some((e) => e.id === codeRequest.sourceQuestionId);
    visual = q !== undefined && pooled ? await traceVisual(env.codeRunner, q, codeRequest.kind, out.result.visual.title) : null;
  } else if (codeRequest !== null) {
    visual = null;
  }
  if (visual !== null) {
    const problems = visualProblems(visual, {
      allowedNumbers: new Set(bundle.allowedNumbers),
      knownQuestionIds: new Set(bundle.knownQuestionIds),
    });
    if (problems.length > 0) visual = null;
  }

  const draft: Extract<StudyNoteContent, { schemaVersion: 2 }> = {
    schemaVersion: 2,
    citations: [],
    tldr: out.result.tldr.slice(0, NOTE_CAPS.tldr),
    keyIdeas: out.result.key_ideas.map((s) => s.slice(0, NOTE_CAPS.keyIdea)).slice(0, NOTE_CAPS.keyIdeasMax),
    workedExample:
      example === null
        ? null
        : {
            sourceQuestionId: example.sourceQuestionId,
            prompt: example.prompt,
            answer: example.answer,
            steps: example.steps.map((s) => s.slice(0, NOTE_CAPS.step)).slice(0, NOTE_CAPS.stepsMax),
            verifiedBy: example.verifiedBy,
          },
    pitfalls: out.result.pitfalls
      .filter((p) => catalogIds.includes(p.misconception_id) || p.misconception_id.trim() === "")
      .map((p) => ({
        misconceptionId: p.misconception_id.trim() === "" ? null : p.misconception_id,
        text: p.text.slice(0, NOTE_CAPS.pitfall),
      }))
      .slice(0, NOTE_CAPS.pitfallsMax),
    tryNext: out.result.try_next.trim() === "" ? null : out.result.try_next.slice(0, NOTE_CAPS.tryNext),
    evidence,
    sources: { curriculumVersion: curriculum.version, questionIds, misconceptionIds: catalogIds },
    fallback: false,
  };

  const seen = new Set((await seenQuestions(env.db, scope.userId)).ids);
  const hasUploads = grounding.refs.length > 0;
  const extra = hasUploads ? await listVisibleExtraQuestions(env.db, scope.userId, curriculum.id) : [];
  const unseen = [...curriculum.questions, ...extra].filter((q) => !seen.has(q.id));
  const targets = leakTargets(unseen, { includeRubrics: hasUploads });
  const transfer = hasUploads ? targets : targets.filter((_, i) => unseen[i]?.is_transfer === true);
  const cited = hasUploads ? applyNoteCitations({
    ...draft,
    tldr: stripNoteMarkers(draft.tldr).trim(),
    pitfalls: draft.pitfalls.map((p) => ({ ...p, text: stripNoteMarkers(p.text).trim() })).filter((p) => p.text !== ""),
    tryNext: draft.tryNext === null ? null : stripNoteMarkers(draft.tryNext).trim() || null,
  }, grounding.refs) : draft;
  const scrubbed = scrubNote(cited, visual, { transfer, unseen: targets, fallbackTldr: concept.description.slice(0, NOTE_CAPS.tldr) });
  const content = scrubbed.content.schemaVersion === 2 && cited.citations.length > 0
    ? applyNoteCitations(scrubbed.content, cited.citations)
    : scrubbed.content;
  const parsed = StudyNoteContentSchema.safeParse(content);
  if (!parsed.success || parsed.data.schemaVersion !== 2 || parsed.data.tldr.trim() === "") {
    return saveFallback();
  }
  const saved = await upsertStudyNote(
    env.db,
    scope.userId,
    { conceptId: concept.id, courseId, content: parsed.data, visual: scrubbed.visual, groundedHash: hash, model: null, traceId, buildOrder },
    now,
  );
  return completed(saved);
}

import { createHash } from "node:crypto";
import {
  NOTE_CAPS,
  StudyNoteContentSchema,
  codeVisualRequest,
  visualFromTeacher,
  visualProblems,
  type Concept,
  type Curriculum,
  type StudyNoteContent,
  type VisualSpec,
} from "@tutorio/core";
import {
  countUserAgentTraces,
  getStudyNote,
  listMasteryAttempts,
  listStudentMisconceptions,
  upsertStudyNote,
  type StudyNoteRow,
} from "@tutorio/db";
import { NotesSchema, ROLES } from "../agents";
import { runAgent, type Env, type Scope } from "../env";
import { notesPrompt } from "../prompts";
import { masteryMap, seenQuestions } from "../progress";
import { notesBundle } from "./bundle";
import { leakTargets, scrubNote } from "./leak";
import { traceVisual } from "./trace";
import { workedExample } from "./worked-example";

export const NOTES_ROLE = ROLES.notes;
export const NOTES_DAILY_LIMIT = 10;
export const NOTES_ACCESS_STATES = ["DEVELOPING", "PROFICIENT", "MASTERED", "REGRESSED"] as const;

export function groundedHash(curriculumVersion: string, conceptId: string, questionIds: readonly string[], misconceptionIds: readonly string[]): string {
  return createHash("sha256")
    .update(JSON.stringify([curriculumVersion, conceptId, [...questionIds].sort(), [...misconceptionIds].sort()]), "utf8")
    .digest("hex");
}

async function evidenceFor(env: Env, userId: string, curriculum: Curriculum, concept: Concept, now: Date): Promise<StudyNoteContent["evidence"]> {
  const attempts = await listMasteryAttempts(env.db, userId, concept.id);
  const counted = attempts.filter((a) => a.outcome !== "insufficient_evidence" && a.verification_tier !== "unverified");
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
): StudyNoteContent {
  return {
    schemaVersion: 1,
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
  content: StudyNoteContent;
  visual: VisualSpec | null;
  cached: boolean;
  outOfDate: boolean;
}

/** Refresh learning evidence without changing generated content or spending model quota. */
export async function refreshNoteEvidence(
  env: Env,
  userId: string,
  curriculum: Curriculum,
  concept: Concept,
  content: StudyNoteContent,
): Promise<StudyNoteContent> {
  return { ...content, evidence: await evidenceFor(env, userId, curriculum, concept, env.now()) };
}

export async function currentHash(env: Env, userId: string, curriculum: Curriculum, concept: Concept): Promise<string> {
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
  return groundedHash(curriculum.version, concept.id, verifiedIds, [...catalogIds, ...activeIds]);
}

export async function buildNote(
  env: Env,
  scope: Scope,
  curriculum: Curriculum,
  concept: Concept,
  force: boolean,
): Promise<{ ok: true; note: BuiltNote } | { ok: false; code: "notes_locked" | "notes_limit" }> {
  const now = env.now();
  const bundle = await notesBundle(env, scope, curriculum, concept);
  if (!NOTES_ACCESS_STATES.includes(bundle.masteryState as (typeof NOTES_ACCESS_STATES)[number])) {
    return { ok: false, code: "notes_locked" };
  }
  const questionIds = bundle.examples.map((e) => e.id);
  const catalogIds = bundle.misconceptions.map((m) => m.id);
  const hash = await currentHash(env, scope.userId, curriculum, concept);
  const stored: StudyNoteRow | null = await getStudyNote(env.db, scope.userId, concept.id);
  const cachedNote = async (row: StudyNoteRow): Promise<BuiltNote> => {
    const evidence = await evidenceFor(env, scope.userId, curriculum, concept, now);
    return { content: { ...row.content, evidence }, visual: row.visual, cached: true, outOfDate: row.groundedHash !== hash };
  };
  if (stored !== null && !force && !stored.content.fallback) {
    return { ok: true, note: await cachedNote(stored) };
  }
  const dayAgo = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  if ((await countUserAgentTraces(env.db, scope.userId, NOTES_ROLE, dayAgo)) >= NOTES_DAILY_LIMIT) {
    if (stored !== null && !force) return { ok: true, note: await cachedNote(stored) };
    return { ok: false, code: "notes_limit" };
  }

  const evidence = await evidenceFor(env, scope.userId, curriculum, concept, now);
  const catalogPitfalls = bundle.misconceptions.map((m) => ({
    misconceptionId: m.id,
    text: m.description.slice(0, NOTE_CAPS.pitfall),
  }));
  const saveFallback = async (): Promise<BuiltNote> => {
    const content = fallbackContent(curriculum, concept, evidence, catalogPitfalls);
    const saved = await upsertStudyNote(
      env.db,
      scope.userId,
      { conceptId: concept.id, content, visual: null, groundedHash: hash, model: null, traceId: null },
      now,
    );
    return { content: saved.content, visual: saved.visual, cached: false, outOfDate: false };
  };
  const out = await runAgent(env, scope, {
    tier: "standard",
    role: NOTES_ROLE,
    ...notesPrompt(bundle),
    schema: NotesSchema,
    inputReference: `concept:${concept.id}`,
  });
  if (out === null) {
    return { ok: true, note: await saveFallback() };
  }

  const example = await workedExample(env, scope, bundle, {
    source_question_id: out.result.source_question_id,
    worked_example_prompt: out.result.worked_example_prompt,
    worked_example_answer: out.result.worked_example_answer,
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

  const draft: StudyNoteContent = {
    schemaVersion: 1,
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
  const unseen = curriculum.questions.filter((q) => !seen.has(q.id));
  const targets = leakTargets(unseen);
  const transfer = targets.filter((_, i) => unseen[i]?.is_transfer === true);
  const scrubbed = scrubNote(draft, visual, { transfer, unseen: targets, fallbackTldr: concept.description.slice(0, NOTE_CAPS.tldr) });
  const parsed = StudyNoteContentSchema.safeParse(scrubbed.content);
  if (!parsed.success || parsed.data.tldr.trim() === "") {
    return { ok: true, note: await saveFallback() };
  }
  const saved = await upsertStudyNote(
    env.db,
    scope.userId,
    { conceptId: concept.id, content: parsed.data, visual: scrubbed.visual, groundedHash: hash, model: null, traceId: null },
    now,
  );
  return { ok: true, note: { content: saved.content, visual: saved.visual, cached: false, outOfDate: false } };
}

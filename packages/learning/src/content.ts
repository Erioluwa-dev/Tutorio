import { gradeFromRubric, type Concept, type Curriculum, type CriterionVerdict, type GradingMode, type MisconceptionType, type Question, type WorkingRecord } from "@tutorio/core";
import { isExtractedQuestionSource, listMasteryAttempts, listStudentMisconceptions } from "@tutorio/db";
import {
  ErrorAnalyzerSchema,
  EvaluatorSchema,
  EVALUATOR_MIN_CONFIDENCE,
  ROLES,
  TeacherExplanationSchema,
  TeacherWorkedSchema,
  type WorkedExample,
  TeacherHintSchema,
  TutorReplySchema,
  type ErrorType,
} from "./agents";
import { genericHint, leaksAnswer, matchMisconception, revealedSolution } from "./checks";
import { hasSpareBudget, runAgent, runAgentStreaming, type Env, type ProseSink, type Scope } from "./env";
import { masteryMap } from "./progress";
import {
  errorAnalyzerPrompt,
  evaluatorPrompt,
  hintPrompt,
  reteachPrompt,
  teachPrompt,
  workedTeachPrompt,
  tutorPrompt,
  type TeachContext,
  type TutorTurn,
} from "./prompts";
import type { AttemptOutcome } from "./types";

export const TRY_A_QUESTION = "Try a question to check your understanding.";

export const conceptOf = (c: Curriculum, id: string): Concept | null => c.concepts.find((x) => x.id === id) ?? null;

async function teachContext(env: Env, scope: Scope, curriculum: Curriculum, concept: Concept): Promise<TeachContext> {
  const states = await masteryMap(env.db, scope.userId);
  const misconceptions = (await listStudentMisconceptions(env.db, scope.userId))
    .filter((m) => m.status === "active" && m.conceptId === concept.id)
    .map((m) => m.description);
  const attempts = await listMasteryAttempts(env.db, scope.userId, concept.id);
  return {
    concept,
    prerequisites: concept.prerequisite_concept_ids.map((id) => ({
      name: conceptOf(curriculum, id)?.name ?? id,
      state: states[id] ?? "UNKNOWN",
    })),
    misconceptions,
    recentOutcomes: attempts.slice(-5).map((a) => a.outcome),
  };
}

export interface Generated {
  text: string;
  fallback: boolean;
}

export interface GeneratedTeaching extends Generated {
  /** The faded worked example for a concept the learner has not started; null otherwise or on fallback. */
  worked: WorkedExample | null;
}

/**
 * A concept the learner has shown nothing of yet (no correct or partly correct answer, which includes someone who
 * answered "I don't know" throughout the starting check) starts from a worked example instead of a bare explanation (R-010).
 */
export function wantsWorkedExample(ctx: TeachContext, state: string): boolean {
  const shownSome = ctx.recentOutcomes.some((o) => o === "correct" || o === "partially_correct");
  return (state === "UNKNOWN" || state === "INTRODUCED") && !shownSome;
}

/** Calls a session keeps in hand after a worked example, for the practice, grading and hints that follow it. */
const WORKED_EXAMPLE_RESERVE = 4;

/** The faded worked example for a novice, or null when the call fails: the ordinary lesson still stands on its own. */
async function generateWorkedExample(env: Env, scope: Scope, ctx: TeachContext, concept: Concept): Promise<WorkedExample | null> {
  const out = await runAgent(env, scope, {
    tier: "standard",
    role: ROLES.teachWorked,
    ...workedTeachPrompt(ctx),
    schema: TeacherWorkedSchema,
    inputReference: `concept:${concept.id}:worked`,
  });
  return out === null ? null : out.result;
}

/** Answer keys are never sent for explanations, so the Teacher cannot leak bank answers. */
export async function generateTeaching(
  env: Env,
  scope: Scope,
  curriculum: Curriculum,
  concept: Concept,
  sink?: ProseSink,
): Promise<GeneratedTeaching> {
  const ctx = await teachContext(env, scope, curriculum, concept);
  const state = (await masteryMap(env.db, scope.userId))[concept.id] ?? "UNKNOWN";
  const call = {
    tier: "standard",
    role: ROLES.teach,
    ...teachPrompt(ctx),
    schema: TeacherExplanationSchema,
    inputReference: `concept:${concept.id}`,
  } as const;
  const out = sink === undefined ? await runAgent(env, scope, call) : await runAgentStreaming(env, scope, call, sink);
  if (out === null) return { text: `${concept.description}\n\n${TRY_A_QUESTION}`, fallback: true, worked: null };
  const worked = wantsWorkedExample(ctx, state) && (await hasSpareBudget(env, scope, WORKED_EXAMPLE_RESERVE)) ? await generateWorkedExample(env, scope, ctx, concept) : null;
  return { text: out.result.explanation, fallback: false, worked };
}

export interface Diagnosis {
  errorType: ErrorType;
  misconceptionId: string | null;
  explanation: string;
  nextCorrection: string;
  confidence: number;
}

const nextCorrectionFor = (q: Question, concept: Concept): string =>
  q.authored_hints?.[0] ?? `Revisit the key idea: ${concept.description}`;

/** Stored as the response of an "I don't know" attempt. */
export const DONT_KNOW_RESPONSE = "I don't know";

/** An honest "I don't know" is not an error to analyse: no LLM call, and feedback that encourages rather than corrects. */
/** The value was right and only its form was not: no Error Analyzer call is needed. */
export function wrongFormDiagnosis(): Diagnosis {
  return {
    errorType: "syntax_format",
    misconceptionId: null,
    explanation: "The value matches; only the way it is written differs from what the question asks for.",
    nextCorrection: "Rewrite the same answer in the form the question asks for.",
    confidence: 1,
  };
}

export function dontKnowDiagnosis(q: Question, concept: Concept): Diagnosis {
  return {
    errorType: "unknown",
    misconceptionId: null,
    explanation: "Saying you don't know is better than guessing. It shows us exactly what to go over next.",
    nextCorrection: nextCorrectionFor(q, concept),
    confidence: 1,
  };
}

/**
 * Catalog indicators first (free, exact); the Error Analyzer only runs when nothing matches, and anything it
 * returns outside the concept's catalog is discarded rather than trusted.
 */
export async function diagnose(
  env: Env,
  scope: Scope,
  curriculum: Curriculum,
  concept: Concept,
  q: Question,
  response: string,
  allowLlm: boolean,
  rubricMisconceptionId: string | null = null,
  working: WorkingRecord | null = null,
): Promise<Diagnosis> {
  const catalog: MisconceptionType[] = curriculum.misconceptions.filter((m) => q.concept_ids.includes(m.concept_id));
  // A rubric mistake linked to the catalog is as decisive as an indicator match, so no Error Analyzer call is needed.
  const matched = catalog.find((m) => m.id === rubricMisconceptionId) ?? matchMisconception(q, response, catalog);
  if (matched !== null) {
    return {
      errorType: "conceptual",
      misconceptionId: matched.id,
      explanation: matched.description,
      nextCorrection: nextCorrectionFor(q, concept),
      confidence: 1,
    };
  }
  const fallback: Diagnosis = {
    errorType: "unknown",
    misconceptionId: null,
    explanation: "That answer was not correct. Compare it with the key idea of this concept and try again.",
    nextCorrection: nextCorrectionFor(q, concept),
    confidence: 0,
  };
  if (!allowLlm) return fallback;
  const out = await runAgent(env, scope, {
    tier: "standard",
    role: ROLES.errorAnalyzer,
    ...errorAnalyzerPrompt({ concept, question: q, response, catalog, working }),
    schema: ErrorAnalyzerSchema,
    inputReference: `question:${q.id}`,
    recordOutput: !isExtractedQuestionSource(q.source),
  });
  if (out === null) return fallback;
  const id = out.result.misconception_type_id;
  return {
    errorType: out.result.error_type,
    misconceptionId: id !== null && catalog.some((m) => m.id === id) ? id : null,
    explanation: out.result.explanation,
    nextCorrection: out.result.next_correction.trim() === "" ? nextCorrectionFor(q, concept) : out.result.next_correction,
    confidence: out.confidence,
  };
}

export async function generateReteach(
  env: Env,
  scope: Scope,
  curriculum: Curriculum,
  concept: Concept,
  q: Question,
  response: string,
  diagnosis: { errorType: string; explanation: string },
  sink?: ProseSink,
): Promise<Generated> {
  const safeFallback = [
    diagnosis.explanation,
    concept.description,
    "Let's review the idea, then try another question.",
  ].find((text) => text.trim() !== "" && !leaksAnswer(q, text)) ?? "Let's review the idea, then try another question.";
  const ctx = await teachContext(env, scope, curriculum, concept);
  const call = {
    tier: "standard",
    role: ROLES.reteach,
    ...reteachPrompt({ ...ctx, question: q, response, diagnosis }),
    schema: TeacherExplanationSchema,
    inputReference: `question:${q.id}`,
    recordOutput: !isExtractedQuestionSource(q.source),
  } as const;
  const out = sink === undefined ? await runAgent(env, scope, call) : await runAgentStreaming(env, scope, call, sink);
  if (out === null) {
    const text = `${safeFallback}\n\n${TRY_A_QUESTION}`;
    return { text: leaksAnswer(q, text) ? safeFallback : text, fallback: true };
  }
  return { text: out.result.explanation, fallback: false };
}

export interface FreeTextGrade {
  outcome: AttemptOutcome;
  reasoningQuality: string | null;
  right: string | null;
  wrong: string | null;
  /** Catalog misconception linked to a rubric mistake the Evaluator found, if any. */
  misconceptionId: string | null;
}

/** Per-criterion verdicts; a criterion judged two different ways is left out, so the judgement counts as incomplete. */
function consistentVerdicts(criteria: readonly { id: string; verdict: CriterionVerdict }[]): Record<string, CriterionVerdict> {
  const verdicts: Record<string, CriterionVerdict> = {};
  const conflicted = new Set<string>();
  for (const c of criteria) {
    const seen = Object.hasOwn(verdicts, c.id) ? verdicts[c.id] : undefined;
    if (seen !== undefined && seen !== c.verdict) conflicted.add(c.id);
    verdicts[c.id] = c.verdict;
  }
  return Object.fromEntries(Object.entries(verdicts).filter(([id]) => !conflicted.has(id)));
}

export const UNGRADED_NOTICE = "We couldn't grade this reliably, so it won't count toward your progress. Try rephrasing your answer, or move on to another question.";

/**
 * The Evaluator judges each rubric criterion; `gradeFromRubric` turns those verdicts into the outcome.
 * Standard tier first; one escalation to reasoning on low confidence or an incomplete judgement; otherwise
 * insufficient_evidence, which never moves mastery.
 */
export async function gradeFreeText(
  env: Env, scope: Scope, q: Question, response: string, mode: GradingMode, options: { recordOutput?: boolean } = {},
): Promise<FreeTextGrade> {
  const insufficient: FreeTextGrade = { outcome: "insufficient_evidence", reasoningQuality: null, right: null, wrong: null, misconceptionId: null };
  const rubric = q.rubric;
  if (rubric === undefined) return insufficient;
  const prompt = evaluatorPrompt(q, rubric, response, mode);
  const base = {
    role: ROLES.evaluator, ...prompt, schema: EvaluatorSchema, inputReference: `question:${q.id}`,
    recordOutput: options.recordOutput ?? !isExtractedQuestionSource(q.source),
  };
  const judge = async (tier: "standard" | "reasoning") => {
    const out = await runAgent(env, scope, { tier, ...base });
    if (out === null || out.confidence < EVALUATOR_MIN_CONFIDENCE || !out.result.judgeable) return null;
    const criteria = consistentVerdicts(out.result.criteria);
    const grade = gradeFromRubric(rubric, { criteria, mistakes: out.result.mistakes_present }, mode);
    return grade.outcome === "insufficient_evidence" ? null : { out, grade };
  };
  const judged = (await judge("standard")) ?? (await judge("reasoning"));
  if (judged === null) return insufficient;
  const { out, grade } = judged;
  const linked = rubric.common_mistakes.find((m) => grade.mistakes.includes(m.id) && m.misconception_id !== undefined);
  return {
    outcome: grade.outcome,
    reasoningQuality: out.result.reasoning_quality,
    right: out.result.what_was_right.trim() === "" ? null : out.result.what_was_right,
    wrong: out.result.what_was_wrong.trim() === "" ? null : out.result.what_was_wrong,
    misconceptionId: linked?.misconception_id ?? null,
  };
}

/** Authored hints win for levels 1-3; Teacher text for levels 1-4 passes the leak check, level 5 may show the answer. */
export async function generateHint(
  env: Env,
  scope: Scope,
  concept: Concept,
  q: Question,
  level: number,
  previous: string[],
): Promise<{ text: string; fallback: boolean } | null> {
  const authored = q.authored_hints?.[level - 1];
  const safeAuthored = authored !== undefined && !leaksAnswer(q, authored) ? authored : undefined;
  if (level <= 3 && safeAuthored !== undefined) return { text: safeAuthored, fallback: true };
  const fallback = (): { text: string; fallback: boolean } | null => {
    if (level === 5) {
      const solution = revealedSolution(q);
      return solution === null ? null : { text: solution, fallback: true };
    }
    const text = safeAuthored ?? genericHint(level);
    return { text: leaksAnswer(q, text) ? "Review the steps and try again." : text, fallback: true };
  };
  const out = await runAgent(env, scope, {
    tier: level <= 2 ? "fast" : "standard",
    role: ROLES.hint,
    ...hintPrompt({ concept, question: q, level, previousHints: previous }),
    schema: TeacherHintSchema,
    inputReference: `question:${q.id}`,
    recordOutput: !isExtractedQuestionSource(q.source),
  });
  if (out === null) return fallback();
  if (level < 5 && leaksAnswer(q, out.result.hint)) return fallback();
  return { text: out.result.hint, fallback: false };
}

/** Said instead of a tutor reply that would give the answer away. */
export const TUTOR_LEAK_REPLY = "I can't give you the answer, but try the next hint, or tell me which step you're stuck on.";

/**
 * One Socratic Tutor reply (03_AI_ORCHESTRATION.md). It is budgeted like every other model call, and a reply that
 * contains the current question's answer is replaced, so chatting can never be a way around the hint ladder.
 */
export interface TutorReplyOutcome {
  reply: string;
  /** A catalogued mistake of this concept that the student's message showed, or null. Never an id the model invented. */
  observedMisconceptionId: string | null;
}

export async function generateTutorReply(
  env: Env,
  scope: Scope,
  curriculum: Curriculum,
  concept: Concept,
  question: Question | null,
  history: readonly TutorTurn[],
  message: string,
): Promise<TutorReplyOutcome | null> {
  const misconceptions = curriculum.misconceptions.filter((m) => m.concept_id === concept.id).map((m) => ({ id: m.id, description: m.description }));
  const out = await runAgent(env, scope, {
    tier: "fast",
    role: ROLES.tutor,
    ...tutorPrompt({ concept, question, history, message, misconceptions }),
    schema: TutorReplySchema,
    inputReference: question === null ? `concept:${concept.id}` : `question:${question.id}`,
    recordOutput: question === null || !isExtractedQuestionSource(question.source),
  });
  if (out === null) return null;
  const said = out.result.observed_misconception_id;
  const observedMisconceptionId = said !== null && misconceptions.some((m) => m.id === said) ? said : null;
  const reply = question !== null && leaksAnswer(question, out.result.reply) ? TUTOR_LEAK_REPLY : out.result.reply;
  return { reply, observedMisconceptionId };
}

import type { CallInput } from "@tutorio/ai";
import { gradeFromRubric, type Question } from "@tutorio/core";
import { user } from "@tutorio/db";
import { createTestDb } from "@tutorio/db/testing";
import type { z } from "zod";
import { EVALUATOR_MIN_CONFIDENCE, EvaluatorSchema, ROLES, type EvaluatorOutput } from "../agents";
import { gradeFreeText } from "../content";
import type { Env, Scope } from "../env";
import type { LlmGateway } from "../types";
import { groupAnswers } from "./load";
import { computeMetrics, evaluateBar, gateDecision, interMarkerAgreement, referenceCriteria, referenceOutcome, type BarResult, type GateDecision, type InterMarker, type RubricMetrics } from "./metrics";
import type { AiOutcome, ComparedAnswer, CriteriaMarks, EvalAnswer, HumanOutcome, RubricEvalRow } from "./types";

// Grades every answer through the production `gradeFreeText` (same prompts, fences, escalation and mode), with no
// network of its own: the caller supplies the gateway. The database is an in-memory one that only receives telemetry rows.

export const SYNTHETIC_MARKER_PREFIX = "synthetic-";

export interface RubricEvalDeps {
  gateway: LlmGateway;
  /** Pause between answers, for provider quotas. */
  pauseMs?: number;
  onProgress?: (line: string) => void;
  now?: () => Date;
}

/** What the Evaluator did for one answer, beyond the grade. Never holds answer text. */
export interface AnswerRun {
  ref: number;
  questionId: string;
  reference: HumanOutcome | null;
  ai: AiOutcome;
  aiCriteria: CriteriaMarks | null;
  /** Evaluator calls made: 1 normally, 2 when it escalated to the reasoning tier. */
  evaluatorCalls: number;
  escalated: boolean;
}

export interface RubricEvalResult {
  /** True when any marker id starts with "synthetic-": the gate is then closed whatever the numbers. */
  synthetic: boolean;
  rows: number;
  /** Distinct answers in the input. */
  distinctAnswers: number;
  /** Answers left out of the bar because their markers disagreed on the outcome. */
  excludedMarkerDisagreement: number;
  metrics: RubricMetrics;
  interMarker: InterMarker;
  bar: BarResult;
  gate: GateDecision;
  runs: AnswerRun[];
  /** Rate of answers that needed the reasoning tier. */
  escalationRate: number | null;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Records what the Evaluator returned, so per-criterion verdicts (which `gradeFreeText` does not return) can be compared. */
function tapEvaluator(inner: LlmGateway): { gateway: LlmGateway; take: () => { calls: number; outputs: EvaluatorOutput[] } } {
  let calls = 0;
  let outputs: EvaluatorOutput[] = [];
  const gateway: LlmGateway = {
    call: async <T extends z.ZodType>(input: CallInput<T>) => {
      const res = await inner.call(input);
      if (input.role === ROLES.evaluator) {
        calls += 1;
        if (res.ok) {
          const parsed = EvaluatorSchema.safeParse(res.output);
          if (parsed.success) outputs.push(parsed.data);
        }
      }
      return res;
    },
  };
  return {
    gateway,
    take() {
      const out = { calls, outputs };
      calls = 0;
      outputs = [];
      return out;
    },
  };
}

/** An Env backed by an in-memory database, which only ever receives agent_run telemetry rows. */
async function createEvalEnv(gateway: LlmGateway, now: () => Date): Promise<{ env: Env; scope: Scope }> {
  const db = await createTestDb();
  const userId = "rubric-eval";
  await db.insert(user).values({ id: userId, name: "rubric-eval", email: "rubric-eval@example.invalid" });
  const env: Env = {
    db,
    gateway,
    now,
    newId: () => crypto.randomUUID(),
    maxLlmCalls: Number.MAX_SAFE_INTEGER,
    runs: undefined,
    defaultSlug: undefined,
    curriculum: () => Promise.resolve(null),
    forgetCurriculum: () => undefined,
    codeRunner: null,
    onGenerationStats: undefined,
  };
  return { env, scope: { userId, sessionId: null, budgetExceeded: false } };
}

function questionOf(a: EvalAnswer): Question {
  return {
    id: a.questionId,
    concept_ids: ["rubric-eval"],
    variant_group: a.questionId,
    difficulty: 3,
    answer_type: "free_text",
    prompt: a.prompt,
    rubric: a.rubric,
    is_transfer: false,
    source: "authored",
  };
}

/**
 * The per-criterion verdicts behind the grade: the first Evaluator output `gradeFreeText` would have accepted
 * (confident enough, judgeable, complete). Null when none was, or when it does not reproduce the outcome.
 */
function acceptedCriteria(a: EvalAnswer, outputs: readonly EvaluatorOutput[], outcome: AiOutcome): CriteriaMarks | null {
  for (const out of outputs) {
    if (out.confidence < EVALUATOR_MIN_CONFIDENCE || !out.result.judgeable) continue;
    const criteria = Object.fromEntries(out.result.criteria.map((c) => [c.id, c.verdict]));
    const grade = gradeFromRubric(a.rubric, { criteria, mistakes: out.result.mistakes_present }, a.mode);
    if (grade.outcome === "insufficient_evidence") continue;
    return grade.outcome === outcome ? criteria : null;
  }
  return null;
}

export async function runRubricEval(deps: RubricEvalDeps, rows: readonly RubricEvalRow[]): Promise<RubricEvalResult> {
  const answers = groupAnswers(rows);
  const tap = tapEvaluator(deps.gateway);
  const { env, scope } = await createEvalEnv(tap.gateway, deps.now ?? (() => new Date()));
  const compared: ComparedAnswer[] = [];
  const runs: AnswerRun[] = [];
  for (const [i, a] of answers.entries()) {
    const grade = await gradeFreeText(env, scope, questionOf(a), a.answer, a.mode);
    const seen = tap.take();
    const reference = referenceOutcome(a);
    const aiCriteria = grade.outcome === "insufficient_evidence" ? null : acceptedCriteria(a, seen.outputs, grade.outcome);
    runs.push({ ref: a.ref, questionId: a.questionId, reference, ai: grade.outcome, aiCriteria, evaluatorCalls: seen.calls, escalated: seen.calls > 1 });
    if (reference !== null) {
      compared.push({ ref: a.ref, questionId: a.questionId, reference, referenceCriteria: referenceCriteria(a), ai: grade.outcome, aiCriteria });
    }
    deps.onProgress?.(`graded ${String(i + 1)}/${String(answers.length)}`);
    if (deps.pauseMs !== undefined && i < answers.length - 1) await sleep(deps.pauseMs);
  }
  const metrics = computeMetrics(compared);
  const bar = evaluateBar(metrics);
  const synthetic = rows.some((r) => r.markerId.startsWith(SYNTHETIC_MARKER_PREFIX));
  return {
    synthetic,
    rows: rows.length,
    distinctAnswers: answers.length,
    excludedMarkerDisagreement: answers.length - compared.length,
    metrics,
    interMarker: interMarkerAgreement(answers),
    bar,
    gate: gateDecision(bar, synthetic),
    runs,
    escalationRate: runs.length === 0 ? null : runs.filter((r) => r.escalated).length / runs.length,
  };
}

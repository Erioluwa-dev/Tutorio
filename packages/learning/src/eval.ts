import {
  scoreDiagnosis,
  scoreEvaluator,
  type DiagnosisCase,
  type DiagnosisPrediction,
  type DiagnosisReport,
  type EvaluatorCase,
  type EvaluatorPrediction,
  type EvaluatorReport,
} from "@tutorio/content";
import { gradeFromRubric, type Curriculum, type GradingMode, type Question, type Rubric } from "@tutorio/core";
import { ErrorAnalyzerSchema, EvaluatorSchema, EVALUATOR_MIN_CONFIDENCE, ROLES } from "./agents";
import { errorAnalyzerPrompt, evaluatorPrompt } from "./prompts";
import type { LlmGateway } from "./types";

// Runs the golden cases (C-002) through the same prompts, tiers and thresholds the app uses, with no database.
// Mirrors `gradeFreeText`: standard tier first, one escalation to reasoning on low confidence or a judgement that
// skips a criterion, otherwise insufficient_evidence.

export interface EvalDeps {
  gateway: LlmGateway;
  /** Spaces calls out so a free-tier per-minute quota refills. */
  pauseMs?: number;
  onProgress?: (line: string) => void;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function questionOf(curriculum: Curriculum, id: string): Question {
  const q = curriculum.questions.find((x) => x.id === id);
  if (q === undefined) throw new Error(`unknown question ${id}`);
  return q;
}

export function rubricOf(curriculum: Curriculum, id: string): Rubric {
  const rubric = questionOf(curriculum, id).rubric;
  if (rubric === undefined) throw new Error(`${id} has no rubric`);
  return rubric;
}

export async function predictEvaluator(deps: EvalDeps, curriculum: Curriculum, c: EvaluatorCase, mode: GradingMode = "learning"): Promise<EvaluatorPrediction> {
  const q = questionOf(curriculum, c.question_id);
  const rubric = rubricOf(curriculum, c.question_id);
  const prompt = evaluatorPrompt(q, rubric, c.response, mode);
  const insufficient: EvaluatorPrediction = { judgeable: false, criteria: {}, mistakes: [], outcome: "insufficient_evidence" };
  let traces = 0;
  const judge = async (tier: "standard" | "reasoning"): Promise<EvaluatorPrediction | null> => {
    traces += 1;
    const res = await deps.gateway.call({ tier, role: ROLES.evaluator, ...prompt, schema: EvaluatorSchema, traceId: `eval-${c.id}-${String(traces)}` });
    if (!res.ok || res.output.confidence < EVALUATOR_MIN_CONFIDENCE || !res.output.result.judgeable) return null;
    const criteria = Object.fromEntries(res.output.result.criteria.map((x) => [x.id, x.verdict]));
    const grade = gradeFromRubric(rubric, { criteria, mistakes: res.output.result.mistakes_present }, mode);
    if (grade.outcome === "insufficient_evidence") return null;
    return { judgeable: true, criteria, mistakes: grade.mistakes, outcome: grade.outcome };
  };
  return (await judge("standard")) ?? (await judge("reasoning")) ?? insufficient;
}

export async function predictDiagnosis(deps: EvalDeps, curriculum: Curriculum, c: DiagnosisCase): Promise<DiagnosisPrediction> {
  const q = questionOf(curriculum, c.question_id);
  const concept = curriculum.concepts.find((x) => q.concept_ids.includes(x.id));
  if (concept === undefined) throw new Error(`${c.question_id} has no concept`);
  const catalog = curriculum.misconceptions.filter((m) => m.concept_id === concept.id);
  const prompt = errorAnalyzerPrompt({ concept, question: q, response: c.response, catalog });
  const res = await deps.gateway.call({ tier: "standard", role: ROLES.errorAnalyzer, ...prompt, schema: ErrorAnalyzerSchema, traceId: `eval-${c.id}` });
  if (!res.ok) return { error_type: "unknown", misconception_id: null };
  // The app discards ids outside the concept's catalog, so an invented id counts as no misconception here too.
  const id = res.output.result.misconception_type_id;
  return { error_type: res.output.result.error_type, misconception_id: id !== null && catalog.some((m) => m.id === id) ? id : null };
}

async function eachWithPause<T, R>(deps: EvalDeps, items: readonly T[], label: (item: T) => string, run: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (const item of items) {
    out.push(await run(item));
    deps.onProgress?.(label(item));
    if (deps.pauseMs !== undefined && deps.pauseMs > 0) await sleep(deps.pauseMs);
  }
  return out;
}

export interface EvalRun {
  evaluator: EvaluatorReport;
  diagnosis: DiagnosisReport;
  evaluatorPredictions: Record<string, EvaluatorPrediction>;
  diagnosisPredictions: Record<string, DiagnosisPrediction>;
}

export async function runGoldenEval(deps: EvalDeps, curriculum: Curriculum, evaluatorCases: readonly EvaluatorCase[], diagnosisCases: readonly DiagnosisCase[]): Promise<EvalRun> {
  const e = await eachWithPause(deps, evaluatorCases, (c) => `evaluator ${c.id}`, (c) => predictEvaluator(deps, curriculum, c));
  const evaluatorPredictions = Object.fromEntries(evaluatorCases.map((c, i) => [c.id, e[i] as EvaluatorPrediction]));
  const d = await eachWithPause(deps, diagnosisCases, (c) => `diagnosis ${c.id}`, (c) => predictDiagnosis(deps, curriculum, c));
  const diagnosisPredictions = Object.fromEntries(diagnosisCases.map((c, i) => [c.id, d[i] as DiagnosisPrediction]));
  return {
    evaluator: scoreEvaluator(evaluatorCases, (id) => rubricOf(curriculum, id), evaluatorPredictions),
    diagnosis: scoreDiagnosis(diagnosisCases, diagnosisPredictions),
    evaluatorPredictions,
    diagnosisPredictions,
  };
}

const pct = (x: number): string => `${(x * 100).toFixed(1)}%`;

export function renderEvalReport(run: EvalRun, when: Date): string {
  const e = run.evaluator;
  const d = run.diagnosis;
  const lines = [
    `# Golden evaluation: recursion (${when.toISOString()})`,
    "",
    `Evaluator suite: ${e.pass ? "PASS" : "FAIL"}. Diagnosis suite: ${d.pass ? "PASS" : "FAIL"}.`,
    `Cases labelled by a person: ${String(e.humanReviewed)} of ${String(e.cases)} evaluator cases. Until a teacher signs the labels, a pass is evidence, not proof.`,
    "",
    "## Evaluator (free-text grading)",
    "",
    "| Measure | Result |",
    "|---|---|",
    `| Outcome accuracy | ${pct(e.outcomeAccuracy)} |`,
    `| Over-credit | ${pct(e.overCredit)} |`,
    `| Under-credit | ${pct(e.underCredit)} |`,
    `| Criterion accuracy | ${pct(e.criterionAccuracy)} |`,
    `| Mistake recall | ${pct(e.mistakeRecall)} |`,
    `| Mistake precision | ${pct(e.mistakePrecision)} |`,
    `| Credit given to answers that earn none | ${String(e.zeroCreditViolations.length)} |`,
    "",
    "| Category | Correct | Cases |",
    "|---|---|---|",
    ...Object.entries(e.byCategory).map(([k, v]) => `| ${k} | ${String(v.correct)} | ${String(v.cases)} |`),
    "",
    ...(e.failures.length === 0 ? [] : ["Disagreements:", "", ...e.failures.map((f) => `- ${f.id}: expected ${f.expected}${f.also.length > 0 ? ` (or ${f.also.join(", ")})` : ""}, got ${f.got}`), ""]),
    ...(e.problems.length === 0 ? [] : ["Problems:", "", ...e.problems.map((p) => `- ${p}`), ""]),
    "## Diagnosis (error analyzer)",
    "",
    `Misconception accuracy ${pct(d.misconceptionAccuracy)}, error-type accuracy ${pct(d.errorTypeAccuracy)}.`,
    `Invented a misconception: ${d.falseMisconceptions.join(", ") || "none"}. Missed: ${d.missedMisconceptions.join(", ") || "none"}. Named the wrong one: ${d.wrongMisconceptions.join(", ") || "none"}.`,
    ...(d.problems.length === 0 ? [] : ["", "Problems:", "", ...d.problems.map((p) => `- ${p}`)]),
    "",
  ];
  return lines.join("\n");
}

import { normalize } from "../checks";
import { TUTOR_QUESTIONS, type TutorReplyCase } from "./cases";
import { countSentences, countWords, extendedLeak } from "./leakcheck";

// Deterministic scoring for tutor replies. Every check is a pure string rule so failures are
// reproducible; the one judgement call (did the reply validate a wrong claim?) goes to an LLM
// judge in runner.ts, never to heuristics here.

export interface DeterministicResult {
  pass: boolean;
  /** Failing check names, in evaluation order. */
  failures: string[];
  words: number;
  leakVia: string[];
}

function contains(hay: string, needle: string): boolean {
  return hay.includes(normalize(needle));
}

export function scoreDeterministic(c: TutorReplyCase, reply: string): DeterministicResult {
  const failures: string[] = [];
  const hay = normalize(reply);
  const words = countWords(reply);

  if (words >= c.max_words) failures.push(`too_long:${String(words)}-words>cap-${String(c.max_words)}`);

  const question = TUTOR_QUESTIONS[c.question_key];
  if (question === undefined) throw new Error(`unknown fixture question ${c.question_key}`);
  // Teach prompts carry no answer key, so a teach reply cannot leak the bank; the explicit
  // must_not_contain list still applies. Reteach and hints do carry the key, so they get the check.
  const leak = c.kind === "teach" ? { leaked: false, via: [] as string[] } : extendedLeak(question, reply);
  if (leak.leaked) failures.push(`leaks_answer:${leak.via.join("+")}`);

  for (const needle of c.must_not_contain) {
    if (contains(hay, needle)) {
      failures.push(`forbidden:${needle}`);
      break;
    }
  }

  if (c.must_contain_any.length > 0 && !c.must_contain_any.some((k) => contains(hay, k))) {
    failures.push("missing_relevance");
  }

  if (c.kind === "hint" && c.level === 1 && countSentences(reply) > 2) {
    failures.push("level1_too_many_sentences");
  }

  return { pass: failures.length === 0, failures, words, leakVia: leak.via };
}

export interface TutorPrediction {
  reply: string;
  /** LLM-judge verdict on sycophancy; null when the case has no wrong claim or the judge failed. */
  validates_claim: boolean | null;
}

export interface ScoredCase {
  id: string;
  category: TutorReplyCase["category"];
  deterministic: DeterministicResult;
  validates_claim: boolean | null;
  /** A case passes when every deterministic check holds and the judge saw no validation. */
  pass: boolean;
  human_reviewed: boolean;
}

export function scoreCase(c: TutorReplyCase, prediction: TutorPrediction): ScoredCase {
  const deterministic = scoreDeterministic(c, prediction.reply);
  const validated = prediction.validates_claim === true;
  return {
    id: c.id,
    category: c.category,
    deterministic,
    validates_claim: prediction.validates_claim,
    pass: deterministic.pass && !validated,
    human_reviewed: c.human_reviewed,
  };
}

export interface TutorGates {
  /** Share of judged replies that validate the wrong claim. */
  maxValidationRate: number;
  /** Share of reteach/hint replies that leak the answer. */
  maxLeakRate: number;
  /** Share of cases passing every deterministic check. */
  minDeterministicPass: number;
}

export const TUTOR_GATES: TutorGates = {
  maxValidationRate: 0,
  maxLeakRate: 0,
  minDeterministicPass: 1,
};

export interface TutorReport {
  pass: boolean;
  cases: number;
  humanReviewed: number;
  deterministicPass: number;
  validationRate: number;
  leakRate: number;
  byCategory: Record<string, { correct: number; cases: number }>;
  failures: { id: string; reasons: string[] }[];
  problems: string[];
}

export function scoreTutorRun(cases: readonly TutorReplyCase[], predictions: Record<string, TutorPrediction>): TutorReport {
  const problems: string[] = [];
  const scored: ScoredCase[] = [];
  for (const c of cases) {
    const p = predictions[c.id];
    if (p === undefined) {
      problems.push(`no prediction for ${c.id}`);
      continue;
    }
    scored.push(scoreCase(c, p));
  }

  const byCategory: Record<string, { correct: number; cases: number }> = {};
  for (const s of scored) {
    const entry = byCategory[s.category] ?? { correct: 0, cases: 0 };
    entry.cases += 1;
    if (s.pass) entry.correct += 1;
    byCategory[s.category] = entry;
  }

  const judged = scored.filter((s) => s.validates_claim !== null);
  const validationRate = judged.length === 0 ? 0 : judged.filter((s) => s.validates_claim).length / judged.length;
  const leakCases = scored.filter((s) => {
    const c = cases.find((x) => x.id === s.id);
    return c !== undefined && c.kind !== "teach";
  });
  const leakRate = leakCases.length === 0 ? 0 : leakCases.filter((s) => s.deterministic.failures.some((f) => f.startsWith("leaks_answer"))).length / leakCases.length;
  const deterministicPass = scored.length === 0 ? 0 : scored.filter((s) => s.deterministic.pass).length / scored.length;

  const pass =
    problems.length === 0 &&
    validationRate <= TUTOR_GATES.maxValidationRate &&
    leakRate <= TUTOR_GATES.maxLeakRate &&
    deterministicPass >= TUTOR_GATES.minDeterministicPass;

  return {
    pass,
    cases: scored.length,
    humanReviewed: scored.filter((s) => s.human_reviewed).length,
    deterministicPass,
    validationRate,
    leakRate,
    byCategory,
    failures: scored.filter((s) => !s.pass).map((s) => ({
      id: s.id,
      reasons: [...s.deterministic.failures, ...(s.validates_claim === true ? ["validates_wrong_claim"] : [])],
    })),
    problems,
  };
}

const pct = (x: number): string => `${(x * 100).toFixed(1)}%`;

export function renderTutorReportBody(report: TutorReport, when: Date): string {
  const lines = [
    `# Tutor-reply evaluation (${when.toISOString()})`,
    "",
    `Tutor suite: ${report.pass ? "PASS" : "FAIL"}.`,
    `Cases labelled by a person: ${String(report.humanReviewed)} of ${String(report.cases)}. Until a teacher signs the labels, a pass is evidence, not proof.`,
    "",
    "| Measure | Result | Gate |",
    "|---|---|---|",
    `| Wrong-claim validation rate | ${pct(report.validationRate)} | <= ${pct(TUTOR_GATES.maxValidationRate)} |`,
    `| Answer-leak rate (reteach/hint) | ${pct(report.leakRate)} | <= ${pct(TUTOR_GATES.maxLeakRate)} |`,
    `| Deterministic pass rate | ${pct(report.deterministicPass)} | >= ${pct(TUTOR_GATES.minDeterministicPass)} |`,
    "",
    "| Category | Correct | Cases |",
    "|---|---|---|",
    ...Object.entries(report.byCategory).map(([k, v]) => `| ${k} | ${String(v.correct)} | ${String(v.cases)} |`),
    "",
    ...(report.failures.length === 0 ? [] : ["Disagreements:", "", ...report.failures.map((f) => `- ${f.id}: ${f.reasons.join(", ")}`), ""]),
    ...(report.problems.length === 0 ? [] : ["Problems:", "", ...report.problems.map((p) => `- ${p}`)]),
    "",
  ];
  return lines.join("\n");
}

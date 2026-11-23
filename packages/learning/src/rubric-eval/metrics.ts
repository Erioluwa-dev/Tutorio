import { D32_BAR, HUMAN_OUTCOMES, type ComparedAnswer, type CriteriaMarks, type EvalAnswer, type HumanOutcome } from "./types";

// Pure metrics for E-017 and the D-32 pass bar. No model, database or clock in here, so every number is checkable by hand.

/** Float slack so a value that is exactly on a threshold in exact arithmetic is not failed by rounding. */
const EPS = 1e-9;

const rate = (n: number, of: number): number | null => (of === 0 ? null : n / of);

export interface Pair {
  a: HumanOutcome;
  b: HumanOutcome;
}

/** Share of pairs that match; null when there are none. */
export function agreementRate(pairs: readonly Pair[]): number | null {
  return rate(pairs.filter((p) => p.a === p.b).length, pairs.length);
}

/**
 * Quadratic-weighted kappa over (incorrect, partially_correct, correct), a being the first rater (rows) and b the second.
 * kappa = 1 - Do / De with weights w = (i - j)^2 / (k - 1)^2; Do is the weighted observed disagreement and De the weighted
 * disagreement expected from the two raters' marginals. Null when De is 0 (both raters used one and the same class
 * throughout), where kappa is undefined.
 */
export function quadraticWeightedKappa(pairs: readonly Pair[]): number | null {
  const k = HUMAN_OUTCOMES.length;
  const n = pairs.length;
  if (n === 0) return null;
  const index = (o: HumanOutcome): number => HUMAN_OUTCOMES.indexOf(o);
  const observed = Array.from({ length: k }, () => new Array<number>(k).fill(0));
  const rows = new Array<number>(k).fill(0);
  const cols = new Array<number>(k).fill(0);
  for (const p of pairs) {
    const i = index(p.a);
    const j = index(p.b);
    (observed[i] as number[])[j] = ((observed[i] as number[])[j] as number) + 1;
    rows[i] = (rows[i] as number) + 1;
    cols[j] = (cols[j] as number) + 1;
  }
  let disagreement = 0;
  let expected = 0;
  for (let i = 0; i < k; i++) {
    for (let j = 0; j < k; j++) {
      const w = ((i - j) * (i - j)) / ((k - 1) * (k - 1));
      disagreement += (w * ((observed[i] as number[])[j] as number)) / n;
      expected += (w * (rows[i] as number) * (cols[j] as number)) / (n * n);
    }
  }
  return expected === 0 ? null : 1 - disagreement / expected;
}

export interface CriterionAgreement {
  questionId: string;
  criterionId: string;
  /** Answers where a human gave this criterion a verdict. */
  n: number;
  agree: number;
  rate: number;
}

/**
 * Per-criterion agreement, over answers where the humans gave that criterion a verdict (consensus when several marked it).
 * An answer the AI gave no usable judgement for counts as a disagreement: it did not produce the verdict.
 */
export function criterionAgreement(answers: readonly ComparedAnswer[]): CriterionAgreement[] {
  const tally = new Map<string, { questionId: string; criterionId: string; n: number; agree: number }>();
  for (const a of answers) {
    for (const [criterionId, human] of Object.entries(a.referenceCriteria)) {
      const key = `${a.questionId}\u0000${criterionId}`;
      const t = tally.get(key) ?? { questionId: a.questionId, criterionId, n: 0, agree: 0 };
      t.n += 1;
      if (a.aiCriteria?.[criterionId] === human) t.agree += 1;
      tally.set(key, t);
    }
  }
  return [...tally.values()].map((t) => ({ ...t, rate: t.agree / t.n })).sort((x, y) => `${x.questionId}/${x.criterionId}`.localeCompare(`${y.questionId}/${y.criterionId}`));
}

/** The mark an AI grade is compared with: every marker's outcome when they agree, null when they do not. */
export function referenceOutcome(answer: EvalAnswer): HumanOutcome | null {
  const first = answer.marks[0]?.humanOutcome;
  return first !== undefined && answer.marks.every((m) => m.humanOutcome === first) ? first : null;
}

/** Per criterion, the verdict every marker who judged it gave; criteria the markers split on are left out. */
export function referenceCriteria(answer: EvalAnswer): CriteriaMarks {
  const ids = new Set(answer.marks.flatMap((m) => Object.keys(m.humanCriteria ?? {})));
  const out: Record<string, CriteriaMarks[string]> = {};
  for (const id of ids) {
    const verdicts = new Set(answer.marks.flatMap((m) => (m.humanCriteria?.[id] === undefined ? [] : [m.humanCriteria[id]])));
    const only = [...verdicts][0];
    if (verdicts.size === 1 && only !== undefined) out[id] = only;
  }
  return out;
}

export interface InterMarker {
  /** Answers marked by at least two markers. */
  answers: number;
  /** Marker pairs compared (an answer with three markers gives three). */
  pairs: number;
  agreement: number | null;
  kappa: number | null;
  /** Answers where the markers did not all agree on the outcome. */
  disagreements: number;
}

/** How well the human markers agree with each other: the ceiling for any AI-vs-human number. */
export function interMarkerAgreement(answers: readonly EvalAnswer[]): InterMarker {
  const multi = answers.filter((a) => a.marks.length >= 2);
  const pairs: Pair[] = [];
  for (const a of multi) {
    for (let i = 0; i < a.marks.length; i++) {
      for (let j = i + 1; j < a.marks.length; j++) pairs.push({ a: (a.marks[i] as { humanOutcome: HumanOutcome }).humanOutcome, b: (a.marks[j] as { humanOutcome: HumanOutcome }).humanOutcome });
    }
  }
  return {
    answers: multi.length,
    pairs: pairs.length,
    agreement: agreementRate(pairs),
    kappa: quadraticWeightedKappa(pairs),
    disagreements: multi.filter((a) => referenceOutcome(a) === null).length,
  };
}

export interface RubricMetrics {
  /** Answers compared (those with a reference mark). */
  answers: number;
  questions: number;
  /** Answers the AI gave a usable grade for; kappa and the confusion matrix are over these. */
  graded: number;
  insufficient: number;
  insufficientRate: number | null;
  /** Outcome agreement over all compared answers; an insufficient_evidence grade counts as a miss. */
  agreement: number | null;
  /** Quadratic-weighted kappa over the graded answers. */
  kappa: number | null;
  /** AI "correct" where the human gave "incorrect", as a share of the human-"incorrect" answers. */
  falseCorrect: { count: number; of: number; rate: number | null };
  criteria: CriterionAgreement[];
  /** Lowest per-criterion agreement; null when no human criteria were given. */
  minCriterionAgreement: number | null;
  /** Rows [reference][AI] in the order incorrect, partially_correct, correct, insufficient_evidence. */
  confusion: number[][];
}

export function computeMetrics(answers: readonly ComparedAnswer[]): RubricMetrics {
  const graded = answers.filter((a): a is ComparedAnswer & { ai: HumanOutcome } => a.ai !== "insufficient_evidence");
  const insufficient = answers.length - graded.length;
  const humanIncorrect = answers.filter((a) => a.reference === "incorrect");
  const falseCount = humanIncorrect.filter((a) => a.ai === "correct").length;
  const criteria = criterionAgreement(answers);
  const labels = [...HUMAN_OUTCOMES, "insufficient_evidence"] as const;
  const confusion = labels.slice(0, 3).map((ref) => labels.map((ai) => answers.filter((a) => a.reference === ref && a.ai === ai).length));
  return {
    answers: answers.length,
    questions: new Set(answers.map((a) => a.questionId)).size,
    graded: graded.length,
    insufficient,
    insufficientRate: rate(insufficient, answers.length),
    agreement: rate(answers.filter((a) => a.ai === a.reference).length, answers.length),
    kappa: quadraticWeightedKappa(graded.map((a) => ({ a: a.reference, b: a.ai }))),
    falseCorrect: { count: falseCount, of: humanIncorrect.length, rate: rate(falseCount, humanIncorrect.length) },
    criteria,
    minCriterionAgreement: criteria.length === 0 ? null : Math.min(...criteria.map((c) => c.rate)),
    confusion,
  };
}

export interface BarCheck {
  id: "sample" | "agreement" | "kappa" | "false_correct" | "criteria";
  label: string;
  /** What was measured, as text. */
  value: string;
  threshold: string;
  pass: boolean;
  /** Why a check that could not be measured fails, or what a vacuous pass means. */
  note: string;
}

export interface BarResult {
  pass: boolean;
  checks: BarCheck[];
}

const pct = (v: number | null): string => (v === null ? "n/a" : `${(v * 100).toFixed(1)}%`);

/**
 * D-32. A number that cannot be measured (no human-"incorrect" answers, kappa undefined) fails: the bar must be shown met,
 * never assumed. The per-criterion check passes with a note when the humans gave no criterion marks at all.
 */
export function evaluateBar(m: RubricMetrics): BarResult {
  const { minAgreement, minKappa, maxFalseCorrect, minCriterionAgreement, minAnswers, minQuestions } = D32_BAR;
  const checks: BarCheck[] = [
    {
      id: "sample",
      label: "Sample size",
      value: `${String(m.answers)} answers, ${String(m.questions)} questions`,
      threshold: `at least ${String(minAnswers)} answers to at least ${String(minQuestions)} questions`,
      pass: m.answers >= minAnswers && m.questions >= minQuestions,
      note: "",
    },
    {
      id: "agreement",
      label: "Outcome agreement",
      value: pct(m.agreement),
      threshold: `at least ${pct(minAgreement)}`,
      pass: m.agreement !== null && m.agreement >= minAgreement - EPS,
      note: m.agreement === null ? "no answers to compare" : "",
    },
    {
      id: "kappa",
      label: "Quadratic-weighted kappa",
      value: m.kappa === null ? "n/a" : m.kappa.toFixed(3),
      threshold: `at least ${minKappa.toFixed(2)}`,
      pass: m.kappa !== null && m.kappa >= minKappa - EPS,
      note: m.kappa === null ? "undefined (no graded answers, or one class throughout)" : "",
    },
    {
      id: "false_correct",
      label: 'AI "correct" where the human gave "incorrect"',
      value: `${pct(m.falseCorrect.rate)} (${String(m.falseCorrect.count)} of ${String(m.falseCorrect.of)})`,
      threshold: `at most ${pct(maxFalseCorrect)}`,
      pass: m.falseCorrect.rate !== null && m.falseCorrect.rate <= maxFalseCorrect + EPS,
      note: m.falseCorrect.rate === null ? 'no human-"incorrect" answers, so the false-correct rate cannot be measured' : "",
    },
    {
      id: "criteria",
      label: "Lowest per-criterion agreement",
      value: pct(m.minCriterionAgreement),
      threshold: `at least ${pct(minCriterionAgreement)} for every criterion`,
      pass: m.minCriterionAgreement === null || m.minCriterionAgreement >= minCriterionAgreement - EPS,
      note: m.minCriterionAgreement === null ? "no human criterion marks were given, so this check is not evaluated" : "",
    },
  ];
  return { pass: checks.every((c) => c.pass), checks };
}

export interface GateDecision {
  /** True only when the bar is met on real data. A reviewed commit still has to flip the switch. */
  open: boolean;
  reasons: string[];
}

/**
 * Whether the evidence is enough to ask for OPEN_KEYS_COUNT_FOR_MASTERY to be turned on. Closed until D-32 is met,
 * and closed for synthetic data whatever it scores.
 */
export function gateDecision(bar: BarResult, synthetic: boolean): GateDecision {
  const reasons = bar.checks.filter((c) => !c.pass).map((c) => `${c.label}: ${c.value} (needs ${c.threshold})`);
  if (synthetic) reasons.unshift("The data is synthetic, which can never open the gate");
  return { open: reasons.length === 0, reasons };
}

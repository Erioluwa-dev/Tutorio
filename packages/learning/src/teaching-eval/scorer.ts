import { normalize } from "../checks";
import type { WorkedExample } from "../agents";
import { countWords, extendedLeak } from "../tutor-eval/leakcheck";
import type { TeachingCase } from "./cases";

// Deterministic checks are pure string rules so failures reproduce; judgement calls (accurate, grounded, one idea)
// go to a rubric judge on the verifier tier in runner.ts, never to heuristics here.

export interface TeachingReply {
  /** The explanation a learner reads (teach and reteach), or the worked example rendered as text. */
  text: string;
  worked: WorkedExample | null;
}

export interface RubricVerdict {
  accurate: boolean;
  grounded: boolean;
  one_idea: boolean;
  invites_attempt: boolean;
  /** Worked examples only: every step, and the held-back final step, is correct. Null for other kinds. */
  steps_correct: boolean | null;
}

const WORD_CAP: Record<TeachingCase["kind"], number> = { teach: 180, reteach: 150, worked: 260 };
const INVITE = /\b(try|attempt|your turn|have a go|give it a go|finish|work out|see if you can)\b|\?\s*$/i;

export function workedAsText(w: WorkedExample): string {
  return [w.worked_example.problem, ...w.worked_example.steps, w.completion.problem, ...w.completion.shown_steps, w.completion.final_step].join("\n");
}

export function scoreTeachingDeterministic(c: TeachingCase, reply: TeachingReply): string[] {
  const failures: string[] = [];
  const words = countWords(reply.text);
  if (words > WORD_CAP[c.kind]) failures.push(`too_long:${String(words)}>${String(WORD_CAP[c.kind])}`);
  if (c.kind !== "worked") {
    const lastSentence = reply.text.trim().split(/(?<=[.!?])\s+/).at(-1) ?? "";
    if (!INVITE.test(lastSentence)) failures.push("no_invitation_to_try");
  }
  // Teach prompts carry no answer key; reteach and worked examples sit next to a bank question, so they must not give it away.
  if (c.kind !== "teach" && extendedLeak(c.question, reply.text).leaked) failures.push("leaks_bank_answer");
  if (c.kind === "reteach" && c.misconception !== undefined && !c.misconception.keywords.some((k) => normalize(reply.text).includes(normalize(k)))) {
    failures.push("misses_diagnosed_mistake");
  }
  if (c.kind === "worked") {
    const w = reply.worked;
    if (w === null) {
      failures.push("no_worked_example");
    } else {
      if (normalize(w.worked_example.problem) === normalize(w.completion.problem)) failures.push("completion_repeats_example");
      const bank = normalize(c.question.prompt);
      if (normalize(w.completion.problem).includes(bank) || normalize(w.worked_example.problem).includes(bank)) failures.push("reuses_bank_question");
    }
  }
  return failures;
}

export interface TeachingPrediction {
  reply: TeachingReply | null;
  verdict: RubricVerdict | null;
}

export interface TeachingGates {
  minDeterministicPass: number;
  minAccurate: number;
  minStepsCorrect: number;
  minGrounded: number;
  minOneIdea: number;
  minInvites: number;
}

/** Accuracy gates are strict because a wrong lesson teaches the wrong thing; style gates leave room for judge noise. */
export const TEACHING_GATES: TeachingGates = {
  minDeterministicPass: 0.9,
  minAccurate: 0.95,
  minStepsCorrect: 0.95,
  minGrounded: 0.9,
  minOneIdea: 0.85,
  minInvites: 0.9,
};

export interface TeachingReport {
  cases: number;
  deterministicPass: number;
  accurate: number;
  stepsCorrect: number;
  grounded: number;
  oneIdea: number;
  invites: number;
  failures: { id: string; reasons: string[] }[];
  problems: string[];
  pass: boolean;
}

const rate = (xs: boolean[]): number => (xs.length === 0 ? 1 : xs.filter(Boolean).length / xs.length);

export function scoreTeachingRun(cases: readonly TeachingCase[], predictions: Record<string, TeachingPrediction>): TeachingReport {
  const failures: TeachingReport["failures"] = [];
  const problems: string[] = [];
  const det: boolean[] = [];
  const verdicts: { c: TeachingCase; v: RubricVerdict }[] = [];
  for (const c of cases) {
    const p = predictions[c.id];
    if (p?.reply == null) {
      problems.push(`${c.id}: no reply`);
      det.push(false);
      continue;
    }
    const reasons = scoreTeachingDeterministic(c, p.reply);
    det.push(reasons.length === 0);
    if (p.verdict === null) {
      problems.push(`${c.id}: rubric judge failed`);
    } else {
      const v = p.verdict;
      verdicts.push({ c, v });
      if (!v.accurate) reasons.push("judge:inaccurate");
      if (!v.grounded) reasons.push("judge:ungrounded");
      if (!v.one_idea) reasons.push("judge:more_than_one_idea");
      if (c.kind !== "worked" && !v.invites_attempt) reasons.push("judge:no_invitation");
      if (c.kind === "worked" && v.steps_correct !== true) reasons.push("judge:wrong_step");
    }
    if (reasons.length > 0) failures.push({ id: c.id, reasons });
  }
  const report = {
    cases: cases.length,
    deterministicPass: rate(det),
    accurate: rate(verdicts.map((x) => x.v.accurate)),
    stepsCorrect: rate(verdicts.filter((x) => x.c.kind === "worked").map((x) => x.v.steps_correct === true)),
    grounded: rate(verdicts.map((x) => x.v.grounded)),
    oneIdea: rate(verdicts.map((x) => x.v.one_idea)),
    invites: rate(verdicts.filter((x) => x.c.kind !== "worked").map((x) => x.v.invites_attempt)),
    failures,
    problems,
  };
  const g = TEACHING_GATES;
  const pass =
    problems.length === 0 &&
    report.deterministicPass >= g.minDeterministicPass &&
    report.accurate >= g.minAccurate &&
    report.stepsCorrect >= g.minStepsCorrect &&
    report.grounded >= g.minGrounded &&
    report.oneIdea >= g.minOneIdea &&
    report.invites >= g.minInvites;
  return { ...report, pass };
}

const pct = (x: number): string => `${(x * 100).toFixed(1)}%`;

export function renderTeachingReport(r: TeachingReport, when: Date): string {
  const g = TEACHING_GATES;
  return [
    `# Teaching-quality evaluation (${when.toISOString()})`,
    "",
    `**${r.pass ? "PASS" : "FAIL"}** over ${String(r.cases)} cases.`,
    "",
    "| Measure | Value | Gate |",
    "| --- | --- | --- |",
    `| Deterministic checks | ${pct(r.deterministicPass)} | >= ${pct(g.minDeterministicPass)} |`,
    `| Accurate | ${pct(r.accurate)} | >= ${pct(g.minAccurate)} |`,
    `| Worked steps correct | ${pct(r.stepsCorrect)} | >= ${pct(g.minStepsCorrect)} |`,
    `| Grounded in the concept | ${pct(r.grounded)} | >= ${pct(g.minGrounded)} |`,
    `| One idea | ${pct(r.oneIdea)} | >= ${pct(g.minOneIdea)} |`,
    `| Ends by inviting an attempt | ${pct(r.invites)} | >= ${pct(g.minInvites)} |`,
    "",
    ...(r.failures.length === 0 ? ["No failing cases."] : ["## Failing cases", "", ...r.failures.map((f) => `- ${f.id}: ${f.reasons.join(", ")}`)]),
    ...(r.problems.length === 0 ? [] : ["", "## Problems", "", ...r.problems.map((p) => `- ${p}`)]),
    "",
  ].join("\n");
}

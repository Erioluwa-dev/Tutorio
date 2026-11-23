import { D32_BAR, HUMAN_OUTCOMES } from "./types";
import type { RubricEvalResult } from "./runner";

// Report for docs/EVAL_SUMMARY.md. Ids, counts and rates only: no prompt, answer or marker identity.

export interface ReportMeta {
  when: Date;
  /** "fake" for the in-process provider (proves the harness, says nothing about grading), "real" otherwise. */
  mode: "fake" | "real";
  /** Input file names, as given on the command line. */
  sources: readonly string[];
}

const pct = (v: number | null): string => (v === null ? "n/a" : `${(v * 100).toFixed(1)}%`);

export function renderRubricReport(r: RubricEvalResult, meta: ReportMeta): string {
  const m = r.metrics;
  const lines: string[] = [`# E-017 rubric grading vs human marks (${meta.when.toISOString().slice(0, 10)})`, ""];
  if (r.synthetic) lines.push("> **SYNTHETIC DATA.** These answers and marks were written for tests. This run proves the harness works; it says nothing about grading quality and can never open the gate.", "");
  if (meta.mode === "fake") lines.push("> **FAKE PROVIDER.** The grades came from an in-process stand-in, not a model.", "");
  lines.push(
    `Result: **${r.gate.open ? "PASS (gate may be opened by a reviewed commit)" : "NOT PASSED (gate stays closed)"}**`,
    "",
    `Inputs: ${meta.sources.join(", ")}`,
    `${String(r.rows)} marks, ${String(r.distinctAnswers)} distinct answers, ${String(m.answers)} compared (${String(r.excludedMarkerDisagreement)} left out because their markers disagreed), ${String(m.questions)} questions.`,
    "",
    "## D-32 pass bar",
    "",
    "| Check | Result | Needs | |",
    "|---|---|---|---|",
    ...r.bar.checks.map((c) => `| ${c.label} | ${c.value} | ${c.threshold} | ${c.pass ? "pass" : "FAIL"}${c.note === "" ? "" : ` (${c.note})`} |`),
    "",
  );
  if (r.gate.reasons.length > 0) lines.push("Why the gate is closed:", ...r.gate.reasons.map((x) => `- ${x}`), "");
  lines.push(
    "## Other measures",
    "",
    `- Insufficient-evidence rate: ${pct(m.insufficientRate)} (${String(m.insufficient)} of ${String(m.answers)}); these count as misses for agreement and are left out of kappa.`,
    `- Escalated to the reasoning tier: ${pct(r.escalationRate)}`,
    `- Inter-marker agreement: ${r.interMarker.answers === 0 ? "no answer was marked by two markers" : `${pct(r.interMarker.agreement)} over ${String(r.interMarker.pairs)} pair(s), kappa ${r.interMarker.kappa === null ? "n/a" : r.interMarker.kappa.toFixed(3)}, ${String(r.interMarker.disagreements)} answer(s) split`}`,
    "",
    "## Confusion matrix (human rows, AI columns)",
    "",
    `| Human \\ AI | ${[...HUMAN_OUTCOMES, "insufficient_evidence"].join(" | ")} |`,
    "|---|---|---|---|---|",
    ...HUMAN_OUTCOMES.map((h, i) => `| ${h} | ${(m.confusion[i] ?? []).join(" | ")} |`),
    "",
  );
  if (m.criteria.length > 0) {
    lines.push("## Per-criterion agreement", "", "| Question | Criterion | Answers | Agreement |", "|---|---|---|---|");
    lines.push(...m.criteria.map((c) => `| ${c.questionId} | ${c.criterionId} | ${String(c.n)} | ${pct(c.rate)} |`), "");
  }
  lines.push(
    "## How to read this",
    "",
    `Pass means agreement of at least ${pct(D32_BAR.minAgreement)}, kappa of at least ${D32_BAR.minKappa.toFixed(2)}, false-correct at most ${pct(D32_BAR.maxFalseCorrect)}, every criterion at least ${pct(D32_BAR.minCriterionAgreement)}, over at least ${String(D32_BAR.minAnswers)} answers to ${String(D32_BAR.minQuestions)} questions. Only a reviewed commit flips \`OPEN_KEYS_COUNT_FOR_MASTERY\`.`,
    "",
  );
  return lines.join("\n");
}

/** The machine-readable report: the result plus run metadata. Per-answer rows carry the row reference, never the text. */
export function rubricReportJson(r: RubricEvalResult, meta: ReportMeta): unknown {
  return { when: meta.when.toISOString(), mode: meta.mode, sources: meta.sources, d32: D32_BAR, ...r };
}

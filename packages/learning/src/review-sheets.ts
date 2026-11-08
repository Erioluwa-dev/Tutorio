import { recursionCurriculum } from "@tutorio/content";
import type { Question } from "@tutorio/core";
import { parseCsv, REVIEW_COLUMNS } from "./benchmark";
import { rng } from "./model-eval/probes";

/**
 * Review sheets for the human key reviews (Q-004). They only prepare the work: nothing here reviews anything, and every
 * verdict column is left empty. Both sheets use the benchmark's review columns, so `bench:score` scores them.
 */
const cell = (v: string): string => `"${v.replaceAll('"', '""')}"`;
const row = (cells: string[]): string => cells.map(cell).join(",");

function keyOf(q: Question): string {
  if (q.answer_type !== "free_text") return q.expected_answer ?? "";
  const r = q.rubric;
  if (r === undefined) return "";
  return [
    `Criteria: ${r.must_include.map((c) => `${c.id}: ${c.description}`).join(" | ")}`,
    r.common_mistakes.length > 0 ? `Common mistakes: ${r.common_mistakes.map((m) => `${m.id}: ${m.description}`).join(" | ")}` : "",
    r.no_credit.length > 0 ? `No credit: ${r.no_credit.join(" | ")}` : "",
    `Partial credit from ${String(r.partial_min)} criteria`,
  ]
    .filter((x) => x !== "")
    .join("\n");
}

/** C-001: every recursion question with its key. Code answers also say how the key was produced. */
export function recursionKeySheet(): string {
  const { concepts, questions } = recursionCurriculum;
  const lines = [REVIEW_COLUMNS.join(",")];
  for (const q of questions) {
    const concept = concepts.find((c) => q.concept_ids.includes(c.id))?.name ?? "";
    lines.push(
      row([
        recursionCurriculum.title,
        concept,
        q.id,
        q.answer_type,
        q.answer_type === "free_text" ? "rubric" : "authored",
        q.prompt,
        (q.options ?? []).map((o) => `${o.id}) ${o.text}`).join(" | "),
        keyOf(q),
        (q.authored_hints ?? []).join(" | "),
        "",
        "",
        "",
      ]),
    );
  }
  return lines.join("\n") + "\n";
}

/** The free-text rubrics on their own, one block each, for the focused rubric review. */
export function recursionRubricSheet(): string {
  const free = recursionCurriculum.questions.filter((q) => q.answer_type === "free_text" && q.rubric !== undefined);
  return [
    "# Recursion rubric review (C-001)",
    "",
    "For each rubric: could a correct answer in any wording meet every criterion; could a wrong answer meet one by accident; are the listed mistakes real, and does each map to the right misconception? Record Y or N and a note.",
    "",
    ...free.flatMap((q) => [
      `## ${q.id}`,
      "",
      `Question: ${q.prompt}`,
      "",
      keyOf(q).replaceAll("\n", "\n\n"),
      "",
      "- Criteria all fair and complete (Y/N): ",
      "- Mistakes real and mapped correctly (Y/N): ",
      "- Notes: ",
      "",
    ]),
  ].join("\n");
}

export interface SampleOptions {
  /** Rows the model review marked wrong (key_correct = N) are always included. */
  sample: number;
  seed: number;
}

/**
 * G-009: the rows a model review flagged, plus a seeded random sample of the rest, from a review.model.csv. The model's
 * verdicts are removed from the verdict columns and kept in the notes, so the reviewer starts from a blank judgement.
 */
export function sampleReviewSheet(modelReviewCsv: string, opts: SampleOptions): { csv: string; flagged: number; sampled: number } {
  const [header, ...rows] = parseCsv(modelReviewCsv);
  if (header === undefined) throw new Error("the review file is empty");
  const col = (name: (typeof REVIEW_COLUMNS)[number]): number => header.indexOf(name);
  const [iKey, iClear, iNotes] = [col("key_correct"), col("question_clear"), col("notes")];
  if ([iKey, iClear, iNotes].some((i) => i < 0)) throw new Error("the review file is missing the verdict columns");
  const flagged = rows.filter((r) => /^n(o)?$/i.test((r[iKey] ?? "").trim()));
  const rest = rows.filter((r) => !flagged.includes(r));
  const next = rng(opts.seed);
  // Seeded Fisher-Yates over the unflagged rows, so the same seed gives the same sample.
  const order = rest.map((_, i) => i);
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [order[i], order[j]] = [order[j] ?? 0, order[i] ?? 0];
  }
  const sampled = order.slice(0, opts.sample).sort((a, b) => a - b).flatMap((i) => (rest[i] === undefined ? [] : [rest[i]]));
  const blank = (r: string[], why: string): string[] => {
    const out = [...r];
    const prior = [out[iKey] ?? "", out[iNotes] ?? ""].filter((x) => x !== "").join(" / ");
    out[iKey] = "";
    out[iClear] = "";
    out[iNotes] = `[${why}${prior === "" ? "" : `: ${prior}`}]`;
    return out;
  };
  const lines = [row(header), ...flagged.map((r) => row(blank(r, "flagged by the model review"))), ...sampled.map((r) => row(blank(r, "random sample")))];
  return { csv: lines.join("\n") + "\n", flagged: flagged.length, sampled: sampled.length };
}

import { RUBRIC_EVAL_SYNTHETIC_ROWS, type SyntheticRubricRow } from "@tutorio/content";
import { toCsv } from "./csv";

const HEADER = ["question_id", "rubric_json", "prompt", "answer", "human_outcome", "human_criteria_json", "marker_id"] as const;

/** The input CSV format, written from rows. Used for the synthetic fixture; also a template for real files. */
export function rowsToCsv(rows: readonly SyntheticRubricRow[]): string {
  return toCsv([
    [...HEADER],
    ...rows.map((r) => [r.question_id, JSON.stringify(r.rubric), r.prompt, r.answer, r.human_outcome, r.human_criteria === undefined ? "" : JSON.stringify(r.human_criteria), r.marker_id]),
  ]);
}

/** The SYNTHETIC fixture (12 answers to 3 questions) as CSV text, for tests and the `--fake` dry run only. */
export const syntheticCsv = (): string => rowsToCsv(RUBRIC_EVAL_SYNTHETIC_ROWS);

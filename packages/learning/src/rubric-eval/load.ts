import { RubricSchema, rubricProblems, type CriterionVerdict, type GradingMode, type Rubric } from "@tutorio/core";
import { z } from "zod";
import { parseCsv } from "./csv";
import { HUMAN_OUTCOMES, type CriteriaMarks, type EvalAnswer, type HumanOutcome, type RubricEvalRow } from "./types";

// CSV columns: question_id, rubric_json, prompt, answer, human_outcome, human_criteria_json?, marker_id, grading_mode?
// `grading_mode` (learning | exam, default learning) is optional: past-paper items are graded in exam mode.
const REQUIRED = ["question_id", "rubric_json", "prompt", "answer", "human_outcome", "marker_id"] as const;
const OPTIONAL = ["human_criteria_json", "grading_mode"] as const;

/** Every problem found, each naming a row and a column but never quoting answer text. */
export class RubricEvalInputError extends Error {
  readonly problems: readonly string[];
  constructor(problems: readonly string[]) {
    super(`invalid rubric-eval input (${String(problems.length)} problem${problems.length === 1 ? "" : "s"}):\n${problems.map((p) => `- ${p}`).join("\n")}`);
    this.name = "RubricEvalInputError";
    this.problems = problems;
  }
}

const CriteriaSchema = z.record(z.string(), z.enum(["met", "partly_met", "not_met"]));

/** Parses and validates one CSV; throws `RubricEvalInputError` listing every problem. */
export function loadRubricEvalRows(csv: string, source = "input"): RubricEvalRow[] {
  const problems: string[] = [];
  let table: string[][];
  try {
    table = parseCsv(csv);
  } catch (e) {
    throw new RubricEvalInputError([`${source}: ${e instanceof Error ? e.message : "unreadable CSV"}`]);
  }
  const header = table[0]?.map((h) => h.trim()) ?? [];
  const missing = REQUIRED.filter((c) => !header.includes(c));
  if (missing.length > 0) throw new RubricEvalInputError([`${source}: missing column${missing.length === 1 ? "" : "s"} ${missing.join(", ")}`]);
  const unknown = header.filter((h) => !(REQUIRED as readonly string[]).includes(h) && !(OPTIONAL as readonly string[]).includes(h));
  if (unknown.length > 0) problems.push(`${source}: unknown column${unknown.length === 1 ? "" : "s"} ${unknown.join(", ")}`);
  const col = (name: string): number => header.indexOf(name);

  const rows: RubricEvalRow[] = [];
  const seen = new Set<string>();
  const byQuestion = new Map<string, { rubric: string; prompt: string; mode: GradingMode }>();
  for (const [i, cells] of table.slice(1).entries()) {
    const row = i + 1;
    const where = `${source} row ${String(row)}`;
    if (cells.length !== header.length) {
      problems.push(`${where}: has ${String(cells.length)} fields, expected ${String(header.length)}`);
      continue;
    }
    const cell = (name: string): string => (cells[col(name)] ?? "").trim();
    const before = problems.length;
    const questionId = cell("question_id");
    const markerId = cell("marker_id");
    const prompt = cell("prompt");
    const answer = cell("answer");
    if (questionId === "") problems.push(`${where}: question_id is empty`);
    if (markerId === "") problems.push(`${where}: marker_id is empty`);
    if (prompt === "") problems.push(`${where}: prompt is empty`);
    if (answer === "") problems.push(`${where}: answer is empty`);

    const outcome = cell("human_outcome");
    if (!(HUMAN_OUTCOMES as readonly string[]).includes(outcome)) problems.push(`${where}: human_outcome must be one of ${HUMAN_OUTCOMES.join(", ")}`);

    let mode: GradingMode = "learning";
    const rawMode = col("grading_mode") >= 0 ? cell("grading_mode") : "";
    if (rawMode === "exam" || rawMode === "learning") mode = rawMode;
    else if (rawMode !== "") problems.push(`${where}: grading_mode must be learning or exam`);

    let rubric: Rubric | null = null;
    try {
      const parsed = RubricSchema.safeParse(JSON.parse(cell("rubric_json")));
      if (!parsed.success) problems.push(`${where}: rubric_json is not a valid rubric (${parsed.error.issues[0]?.path.join(".") ?? "root"})`);
      else if (rubricProblems(parsed.data).length > 0) problems.push(`${where}: rubric_json is inconsistent (${rubricProblems(parsed.data).join("; ")})`);
      else rubric = parsed.data;
    } catch {
      problems.push(`${where}: rubric_json is not valid JSON`);
    }

    let criteria: CriteriaMarks | null = null;
    const rawCriteria = col("human_criteria_json") >= 0 ? cell("human_criteria_json") : "";
    if (rawCriteria !== "") {
      try {
        const parsed = CriteriaSchema.safeParse(JSON.parse(rawCriteria));
        if (!parsed.success) problems.push(`${where}: human_criteria_json must map criterion ids to met, partly_met or not_met`);
        else {
          criteria = parsed.data as Record<string, CriterionVerdict>;
          const known = new Set(rubric?.must_include.map((c) => c.id) ?? []);
          const stray = Object.keys(criteria).filter((id) => rubric !== null && !known.has(id));
          if (stray.length > 0) problems.push(`${where}: human_criteria_json names criteria not in the rubric (${stray.join(", ")})`);
        }
      } catch {
        problems.push(`${where}: human_criteria_json is not valid JSON`);
      }
    }

    if (rubric !== null && questionId !== "") {
      const text = JSON.stringify(rubric);
      const prior = byQuestion.get(questionId);
      if (prior === undefined) byQuestion.set(questionId, { rubric: text, prompt, mode });
      else if (prior.rubric !== text || prior.prompt !== prompt || prior.mode !== mode) {
        problems.push(`${where}: question ${questionId} has a different prompt, rubric or grading_mode than its earlier rows`);
      }
    }
    const dupe = `${questionId}\u0000${answer}\u0000${markerId}`;
    if (seen.has(dupe)) problems.push(`${where}: this marker already marked this answer`);
    seen.add(dupe);

    if (problems.length === before && rubric !== null) {
      rows.push({ row, questionId, prompt, rubric, answer, humanOutcome: outcome as HumanOutcome, humanCriteria: criteria, markerId, mode });
    }
  }
  if (table.length < 2) problems.push(`${source}: no data rows`);
  if (problems.length > 0) throw new RubricEvalInputError(problems);
  return rows;
}

/** Groups rows into distinct answers (same question, same text); the marks of several markers end up together. */
export function groupAnswers(rows: readonly RubricEvalRow[]): EvalAnswer[] {
  const groups = new Map<string, RubricEvalRow[]>();
  for (const r of rows) {
    const key = `${r.questionId}\u0000${r.answer}`;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  return [...groups.values()].map((marks) => {
    const first = marks[0] as RubricEvalRow;
    return { ref: first.row, questionId: first.questionId, prompt: first.prompt, rubric: first.rubric, answer: first.answer, mode: first.mode, marks };
  });
}

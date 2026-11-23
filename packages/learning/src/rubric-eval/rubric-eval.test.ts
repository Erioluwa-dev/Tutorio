import { describe, expect, test } from "bun:test";
import { RUBRIC_EVAL_SYNTHETIC_ROWS } from "@tutorio/content";
import { createGateway, defaultConfig } from "@tutorio/ai";
import { createFakeProviders } from "../fake-ai";
import { agentOutput, createFakeGateway } from "../test-support";
import { parseCsv, toCsv } from "./csv";
import { groupAnswers, loadRubricEvalRows, RubricEvalInputError } from "./load";
import { renderRubricReport, rubricReportJson } from "./report";
import { runRubricEval } from "./runner";
import { rowsToCsv, syntheticCsv } from "./synthetic";

const rubricJson = JSON.stringify({
  profile: "explain_concept",
  must_include: [{ id: "a", description: "idea a" }, { id: "b", description: "idea b" }],
  common_mistakes: [],
  no_credit: [],
  partial_min: 1,
});
const fakeProviderGateway = () => createGateway({ config: defaultConfig, providers: createFakeProviders() });
const HEADER = "question_id,rubric_json,prompt,answer,human_outcome,human_criteria_json,marker_id";
const csvRow = (over: Partial<Record<string, string>> = {}): string =>
  toCsv([[over["q"] ?? "q1", over["rubric"] ?? rubricJson, "Explain a and b.", over["answer"] ?? "an answer", over["outcome"] ?? "correct", over["criteria"] ?? "", over["marker"] ?? "m1"]]).trim();

const verdicts = (a: "met" | "partly_met" | "not_met", b: "met" | "partly_met" | "not_met", judgeable = true) =>
  agentOutput({ judgeable, criteria: [{ id: "a", verdict: a }, { id: "b", verdict: b }], mistakes_present: [], reasoning_quality: "ok", what_was_right: "", what_was_wrong: "" });

describe("csv", () => {
  test("round-trips quotes, commas and newlines", () => {
    const rows = [["a", 'he said "hi", then\nleft', ""], ["x", "y", "z"]];
    expect(parseCsv(toCsv(rows))).toEqual(rows);
  });
});

describe("loading", () => {
  test("the synthetic fixture loads: 12 distinct answers to 3 questions, three of them double-marked", () => {
    const rows = loadRubricEvalRows(syntheticCsv(), "synthetic");
    expect(rows).toHaveLength(RUBRIC_EVAL_SYNTHETIC_ROWS.length);
    const answers = groupAnswers(rows);
    expect(answers).toHaveLength(12);
    expect(new Set(answers.map((a) => a.questionId)).size).toBe(3);
    expect(answers.filter((a) => a.marks.length === 2)).toHaveLength(3);
    expect(rows.every((r) => r.markerId.startsWith("synthetic-"))).toBe(true);
    expect(rowsToCsv(RUBRIC_EVAL_SYNTHETIC_ROWS)).toBe(syntheticCsv());
  });

  const problemsOf = (csv: string): readonly string[] => {
    try {
      loadRubricEvalRows(csv, "f.csv");
    } catch (e) {
      if (e instanceof RubricEvalInputError) return e.problems;
      throw e;
    }
    return [];
  };

  test("reports every problem with its row, never the answer text", () => {
    const csv = [
      HEADER,
      csvRow({ outcome: "mostly" }),
      csvRow({ rubric: "{not json" }),
      csvRow({ criteria: '{"zzz":"met"}', answer: "secret student text" }),
      csvRow({ criteria: '{"a":"fine"}' }),
      csvRow({ marker: "" }),
      csvRow({ rubric: JSON.stringify({ ...JSON.parse(rubricJson), partial_min: 5 }) }),
      csvRow({ answer: "x" }),
      csvRow({ answer: "x" }),
    ].join("\n");
    const problems = problemsOf(csv);
    expect(problems).toContain("f.csv row 1: human_outcome must be one of incorrect, partially_correct, correct");
    expect(problems).toContain("f.csv row 2: rubric_json is not valid JSON");
    expect(problems.some((p) => p.startsWith("f.csv row 3") && p.includes("not in the rubric"))).toBe(true);
    expect(problems.some((p) => p.startsWith("f.csv row 4") && p.includes("met, partly_met or not_met"))).toBe(true);
    expect(problems).toContain("f.csv row 5: marker_id is empty");
    expect(problems.some((p) => p.startsWith("f.csv row 6") && p.includes("inconsistent"))).toBe(true);
    expect(problems).toContain("f.csv row 8: this marker already marked this answer");
    expect(problems.join("\n")).not.toContain("secret student text");
  });

  test("rejects missing columns, empty files, short rows, bad grading_mode and a question whose rubric changes", () => {
    expect(problemsOf("question_id,answer\nq,a")[0]).toContain("missing columns");
    expect(problemsOf(HEADER).some((p) => p.includes("no data rows"))).toBe(true);
    expect(problemsOf(`${HEADER}\nq1,only`).some((p) => p.includes("has 2 fields, expected 7"))).toBe(true);
    expect(problemsOf(`${HEADER},grading_mode\n${csvRow()},sometimes`).some((p) => p.includes("grading_mode must be learning or exam"))).toBe(true);
    const changed = JSON.stringify({ ...JSON.parse(rubricJson), partial_min: 2 });
    expect(problemsOf([HEADER, csvRow(), csvRow({ rubric: changed, answer: "other" })].join("\n")).some((p) => p.includes("different prompt, rubric or grading_mode"))).toBe(true);
  });

  test("accepts an optional grading_mode column", () => {
    const rows = loadRubricEvalRows(`${HEADER},grading_mode\n${csvRow()},exam\n`);
    expect(rows[0]?.mode).toBe("exam");
  });
});

describe("runner", () => {
  const rows = loadRubricEvalRows(
    [
      HEADER,
      csvRow({ answer: "both ideas", outcome: "correct", criteria: '{"a":"met","b":"met"}' }),
      csvRow({ answer: "unsure answer", outcome: "partially_correct", criteria: '{"a":"met","b":"not_met"}' }),
      csvRow({ answer: "gibberish", outcome: "incorrect", criteria: '{"a":"not_met","b":"not_met"}' }),
      csvRow({ answer: "wrong", outcome: "incorrect" }),
    ].join("\n"),
  );

  test("grades through the evaluator role, escalates on low confidence, and records insufficient evidence", async () => {
    const fake = createFakeGateway();
    fake.script(
      "evaluator",
      { out: verdicts("met", "met") }, // answer 1: accepted at once
      { out: agentOutput({ judgeable: true, criteria: [{ id: "a", verdict: "met" }, { id: "b", verdict: "met" }], mistakes_present: [], reasoning_quality: "", what_was_right: "", what_was_wrong: "" }, 0.3) }, // answer 2: low confidence ...
      { out: verdicts("met", "not_met") }, // ... so it escalates and the reasoning tier decides
      { out: verdicts("not_met", "not_met", false) }, // answer 3: not judgeable ...
      { out: verdicts("not_met", "not_met", false) }, // ... on both tiers: insufficient evidence
      { out: verdicts("not_met", "not_met") }, // answer 4
    );
    const result = await runRubricEval({ gateway: fake.gateway }, rows);

    expect(fake.callsFor("evaluator").map((c) => c.tier)).toEqual(["standard", "standard", "reasoning", "standard", "reasoning", "standard"]);
    expect(fake.callsFor("evaluator")[0]?.user).toContain("student-response"); // the production prompt, with the answer fenced
    expect(result.runs.map((r) => [r.ai, r.escalated, r.evaluatorCalls])).toEqual([
      ["correct", false, 1],
      ["partially_correct", true, 2],
      ["insufficient_evidence", true, 2],
      ["incorrect", false, 1],
    ]);
    expect(result.runs[1]?.aiCriteria).toEqual({ a: "met", b: "not_met" }); // from the reasoning call, not the rejected one
    expect(result.runs[2]?.aiCriteria).toBeNull();
    expect(result.escalationRate).toBe(0.5);

    const m = result.metrics;
    expect(m.answers).toBe(4);
    expect(m.agreement).toBe(0.75); // answer 3 was a miss
    expect(m.insufficient).toBe(1);
    expect(m.insufficientRate).toBe(0.25);
    expect(m.falseCorrect).toEqual({ count: 0, of: 2, rate: 0 });
    // criterion a: answers 1 (met=met), 2 (met=met), 3 (no AI verdict, miss): 2 of 3; criterion b: 1 (met), 2 (not_met), 3 miss: 2 of 3.
    expect(m.criteria.map((c) => [c.criterionId, c.n, c.agree])).toEqual([["a", 3, 2], ["b", 3, 2]]);
    expect(result.synthetic).toBe(false);
    expect(result.bar.pass).toBe(false); // 4 answers, 1 question
    expect(result.gate.open).toBe(false);
  });

  test("a gateway outage is insufficient evidence, never a grade", async () => {
    const fake = createFakeGateway(); // nothing scripted: every call fails
    const result = await runRubricEval({ gateway: fake.gateway }, rows);
    expect(result.runs.every((r) => r.ai === "insufficient_evidence")).toBe(true);
    expect(result.metrics.agreement).toBe(0);
    expect(result.metrics.kappa).toBeNull();
  });

  test("exam mode reaches the Evaluator prompt", async () => {
    const fake = createFakeGateway();
    fake.script("evaluator", { out: verdicts("met", "met") });
    await runRubricEval({ gateway: fake.gateway }, loadRubricEvalRows(`${HEADER},grading_mode\n${csvRow()},exam\n`));
    expect(fake.callsFor("evaluator")[0]?.system).toContain("Mode exam");
  });

  test("answers whose markers disagree leave the bar and show up as inter-marker disagreement", async () => {
    const twoMarkers = loadRubricEvalRows([HEADER, csvRow({ answer: "x", outcome: "correct", marker: "m1" }), csvRow({ answer: "x", outcome: "partially_correct", marker: "m2" }), csvRow({ answer: "y", outcome: "correct", marker: "m1" }), csvRow({ answer: "y", outcome: "correct", marker: "m2" })].join("\n"));
    const fake = createFakeGateway();
    fake.script("evaluator", { out: verdicts("met", "met") }, { out: verdicts("met", "met") });
    const result = await runRubricEval({ gateway: fake.gateway }, twoMarkers);
    expect(result.distinctAnswers).toBe(2);
    expect(result.excludedMarkerDisagreement).toBe(1);
    expect(result.metrics.answers).toBe(1);
    expect(result.interMarker).toMatchObject({ answers: 2, pairs: 2, agreement: 0.5, disagreements: 1 });
  });

  test("the synthetic fixture runs on the fake provider, is flagged synthetic, and can never open the gate", async () => {
    const result = await runRubricEval({ gateway: fakeProviderGateway() }, loadRubricEvalRows(syntheticCsv()));
    expect(result.synthetic).toBe(true);
    expect(result.metrics.answers).toBe(11); // one answer's two markers disagree
    expect(result.gate.open).toBe(false);
    expect(result.gate.reasons[0]).toContain("synthetic");
  });

  test("the report carries the verdict, the bar table and the labels, and no answer or prompt text", async () => {
    const result = await runRubricEval({ gateway: fakeProviderGateway() }, loadRubricEvalRows(syntheticCsv()));
    const meta = { when: new Date("2026-11-23T10:00:00Z"), mode: "fake", sources: ["synthetic fixture"] } as const;
    const md = renderRubricReport(result, meta);
    expect(md).toContain("# E-017 rubric grading vs human marks (2026-11-23)");
    expect(md).toContain("SYNTHETIC DATA");
    expect(md).toContain("FAKE PROVIDER");
    expect(md).toContain("NOT PASSED (gate stays closed)");
    expect(md).toContain("| Outcome agreement |");
    expect(md).toContain("| Quadratic-weighted kappa |");
    expect(md).toContain("Confusion matrix");
    const json = JSON.stringify(rubricReportJson(result, meta));
    for (const row of RUBRIC_EVAL_SYNTHETIC_ROWS) {
      expect(md).not.toContain(row.answer);
      expect(json).not.toContain(row.answer);
      expect(json).not.toContain(row.prompt);
    }
    const parsed = rubricReportJson(result, meta) as { gate: { open: boolean }; d32: { minAnswers: number }; metrics: { answers: number } };
    expect(parsed.gate.open).toBe(false);
    expect(parsed.d32.minAnswers).toBe(60);
    expect(parsed.metrics.answers).toBe(11);
  });
});

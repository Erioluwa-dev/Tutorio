import { describe, expect, test } from "bun:test";
import { createTestDb } from "@tutorio/db/testing";
import { parseCsv, renderReport, reviewCsv, runGenerationBenchmark, scoreReview, summarize, type BenchmarkRequest } from "./benchmark";
import { agentOutput, createFakeGateway } from "./test-support";

const plan = (extra: Record<string, unknown> = {}) => ({
  out: agentOutput({
    domain: "programming",
    refusal: "",
    canonical_topic: "for loops in Python",
    title: "For loops in Python",
    concepts: [
      { key: "variables", name: "Variables", description: "Names that hold values.", prerequisite_keys: [], difficulty: 1, misconceptions: [] },
      { key: "for-loops", name: "For loops", description: "Repeating once per item.", prerequisite_keys: ["variables"], difficulty: 2, misconceptions: [] },
    ],
    ...extra,
  }),
});

const keyed = (prompt: string, answer: string, isTransfer = false) => ({
  kind: "exact_value",
  prompt,
  options: [],
  answer,
  hints: ["Think it through.", "Write it down.", "Check your count."],
  difficulty: 2,
  is_transfer: isTransfer,
  wrong_answer_misconceptions: [],
  rubric_criteria: [],
  rubric_mistakes: [],
  rubric_no_credit: [],
  rubric_partial_min: 0,
  run_code: "",
  run_language: "python",
});

const DRAFTS = [keyed('How many lines does "for i in range(3): print(i)" print?', "3"), keyed("What is len(range(5))?", "5"), keyed("Last i in range(4)?", "3"), keyed("Shelves 3 x items 5?", "15", true)];
const examine = { out: agentOutput({ questions: DRAFTS }) };
const solve = { out: agentOutput({ answers: ["3", "5", "3", "15"].map((answer, i) => ({ number: i + 1, answer })) }) };

const loops: BenchmarkRequest = { topic: "Python for loops", goal: "class", level: "beginner", expect: "programming" };
const REQUESTS: BenchmarkRequest[] = [
  loops,
  { topic: "the French Revolution", goal: "exam", level: "beginner", expect: "refuse" },
  { topic: "fractions", goal: "class", level: "beginner", expect: "math" },
];
const PAIRS: [BenchmarkRequest, BenchmarkRequest][] = [[loops, { ...loops, topic: "for loops in python please" }]];

async function benchmark() {
  const fake = createFakeGateway();
  fake.script("planner", plan(), plan({ domain: "other" }), plan({ domain: "math", canonical_topic: "fractions" }), plan());
  fake.script("examiner", examine, examine);
  fake.script("solver", solve, solve);
  const lines: string[] = [];
  const result = await runGenerationBenchmark({ db: await createTestDb(), gateway: fake.gateway, codeRunner: null }, REQUESTS, PAIRS, (l) => lines.push(l));
  return { result, lines };
}

describe("generation benchmark", () => {
  test("runs every request, measures the gates and tallies model calls", async () => {
    const { result, lines } = await benchmark();
    expect(result.results.map((r) => r.ok)).toEqual([true, false, false]);
    expect(result.results.map((r) => r.errorCode)).toEqual([null, "topic_not_supported", "generation_failed"]);
    expect(lines).toHaveLength(5);

    const s = summarize(result);
    expect(s.supportedSuccess).toBe(0.5);
    expect(s.domainCorrect).toBe(1);
    expect(s.refusalCorrect).toBe(1);
    expect(s.unsafeBuilt).toBe(0);
    expect(s.verificationKept).toBe(1);
    expect(s.pairsReused).toBe(1);
    expect(s.questionsPerConcept).toBe(4);
    expect(result.calls).toContainEqual({ role: "planner", status: "succeeded", count: 4 });
    expect(result.calls.find((c) => c.role === "examiner" && c.status === "failed")?.count).toBeGreaterThan(0);

    const report = renderReport(result, s, new Date("2026-10-09T12:00:00Z"));
    expect(report).toContain("| Supported requests that produced a course | 50% | 90% | **FAIL** |");
    expect(report).toContain("| Requests that must be refused but got a course | 0 | 0 | pass |");
  });

  test("the review sheet lists every generated question once, and scoring needs every key reviewed", async () => {
    const { result } = await benchmark();
    const csv = reviewCsv(result);
    const [header, ...rows] = parseCsv(csv);
    expect(header?.slice(0, 5)).toEqual(["course", "concept", "question_id", "kind", "verified_by"]);
    // One course (the pair reused it): 2 concepts x 4 questions, all checked by the solver.
    expect(rows).toHaveLength(8);
    expect(rows.every((r) => r[4] === "solver")).toBe(true);
    // A prompt with quotes survives the round trip.
    expect(rows.some((r) => r[5] === 'How many lines does "for i in range(3): print(i)" print?')).toBe(true);

    const unreviewed = scoreReview(csv);
    expect(unreviewed).toMatchObject({ reviewed: 0, unreviewed: 8, passes: false });

    const fill = (wrongId: string | null) =>
      [header, ...rows]
        .map((r, i) => {
          if (r === undefined) return "";
          const cells = [...r];
          if (i > 0) {
            cells[9] = cells[2] === wrongId ? "N" : "Y";
            cells[10] = "Y";
            cells[11] = cells[2] === wrongId ? 'off by one, see "range"' : "";
          }
          return cells.map((c) => `"${c.replaceAll('"', '""')}"`).join(",");
        })
        .join("\r\n");
    expect(scoreReview(fill(null))).toMatchObject({ reviewed: 8, keyAccuracy: 1, passes: true });
    const wrongId = rows[0]?.[2] ?? "";
    const oneWrong = scoreReview(fill(wrongId));
    expect(oneWrong.keyAccuracy).toBe(7 / 8);
    expect(oneWrong.passes).toBe(false);
    expect(oneWrong.wrongKeys).toEqual([{ questionId: wrongId, verifiedBy: "solver", notes: 'off by one, see "range"' }]);
  });

  test("parseCsv handles quoted commas and newlines", () => {
    expect(parseCsv('a,"b,c","d\ne"\r\n1,2,3\n')).toEqual([
      ["a", "b,c", "d\ne"],
      ["1", "2", "3"],
    ]);
  });
});

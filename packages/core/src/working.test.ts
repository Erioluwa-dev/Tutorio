import { describe, expect, test } from "bun:test";
import type { MathChecker, StepResult } from "./answer-grading";
import type { Question } from "./curriculum";
import { firstInvalidStep, gradeWorking, invalidStepNote, splitWorking, WORKING_LIMITS } from "./working";

const q: Question = {
  id: "q", concept_ids: ["c"], variant_group: "g", difficulty: 1, answer_type: "exact_value",
  prompt: "p", expected_answer: "2", is_transfer: false, source: "authored",
};

function checker(results: StepResult[] | Error): MathChecker & { seen: unknown[] } {
  const c = {
    seen: [] as unknown[],
    check: () => Promise.resolve("equivalent" as const),
    checkWorking: (input: unknown): Promise<StepResult[]> => {
      c.seen.push(input);
      return results instanceof Error ? Promise.reject(results) : Promise.resolve(results);
    },
  };
  return c;
}

describe("splitWorking", () => {
  test("one step per line, blanks dropped, caps enforced", () => {
    expect(splitWorking("2x+3=7\r\n\n  2x=4  \n\nx=2\n")).toEqual(["2x+3=7", "2x=4", "x=2"]);
    expect(splitWorking(Array.from({ length: 80 }, (_, i) => `x=${String(i)}`).join("\n"))).toHaveLength(WORKING_LIMITS.maxLines);
    expect(splitWorking("1\n".repeat(5000)).length).toBeLessThanOrEqual(WORKING_LIMITS.maxLines);
    expect(splitWorking("   \n \n")).toEqual([]);
  });
});

describe("gradeWorking", () => {
  test("keeps the checker's verdicts and the text on the record", async () => {
    const c = checker([
      { line: 1, verdict: "unchecked" },
      { line: 2, verdict: "valid", from: 1 },
      { line: 3, verdict: "invalid", from: 2 },
    ]);
    const got = await gradeWorking(q, "3", "2x+3=7\n2x=4\nx=3", c);
    expect(got?.text).toBe("2x+3=7\n2x=4\nx=3");
    expect(got?.steps.map((s) => s.verdict)).toEqual(["unchecked", "valid", "invalid"]);
    const bad = firstInvalidStep(got);
    expect(bad).toMatchObject({ line: 3, from: 2 });
    expect(bad && invalidStepNote(bad)).toBe("Line 3 doesn't follow from line 2.");
    expect(c.seen).toEqual([{ lines: ["2x+3=7", "2x=4", "x=3"], finalAnswer: "3", expected: "2" }]);
  });

  test("no working, no checker, a failing checker or a bad reply leave every step unchecked", async () => {
    expect(await gradeWorking(q, "2", "  \n ", checker([]))).toBeNull();
    const checkers: (MathChecker | null)[] = [
      null,
      checker(new Error("timed out")),
      checker([{ line: 1, verdict: "valid" }]),
      { check: () => Promise.resolve("equivalent" as const) },
    ];
    for (const c of checkers) {
      const got = await gradeWorking(q, "2", "a\nb", c);
      expect(got?.steps.map((s) => s.verdict)).toEqual(["unchecked", "unchecked"]);
      expect(firstInvalidStep(got)).toBeNull();
    }
  });

  test("an over-long line is not sent to the checker", async () => {
    const c = checker([
      { line: 1, verdict: "unchecked" },
      { line: 2, verdict: "valid", from: 1 },
    ]);
    const got = await gradeWorking(q, "2", `${"1+".repeat(300)}1\nx=2`, c);
    expect((c.seen[0] as { lines: string[] }).lines[0]).toBe("");
    expect(got?.steps[0]?.text.length).toBe(WORKING_LIMITS.maxLineChars);
  });

  test("the note names the line a step was compared with", () => {
    expect(invalidStepNote({ line: 4, text: "x", verdict: "invalid", from: 2 })).toBe("Line 4 doesn't follow from line 2.");
    expect(invalidStepNote({ line: 4, text: "x", verdict: "invalid" })).toBe("Line 4 doesn't follow from line 3.");
  });
});

import { describe, expect, test } from "bun:test";
import { assertCountsOnly, toJobEventRow, type JobEventRow, type RunEvent } from "./run-event";

const base: RunEvent = {
  runId: "r1",
  parentId: null,
  kind: "stage",
  stage: "write_questions",
  state: "running",
  counts: { done: 1, total: 3 },
  startedAt: new Date("2026-01-01T00:00:00Z"),
  finishedAt: null,
};

describe("run event", () => {
  test("a Dev Mode event may carry tool name and arguments, but the stored row never does", () => {
    const dev: RunEvent = { ...base, toolName: "bash", args: { cmd: "ls" } };
    const row = toJobEventRow(dev);
    expect("toolName" in row).toBe(false);
    expect("args" in row).toBe(false);
    expect(Object.keys(row).sort()).toEqual(["counts", "finishedAt", "kind", "parentId", "runId", "stage", "startedAt", "state"]);
  });

  test("type level: a stored row has no field for question text or answer keys", () => {
    // @ts-expect-error a job_event row has no prompt field
    const withPrompt: JobEventRow = { ...toJobEventRow(base), prompt: "What is 2+2?" };
    // @ts-expect-error nor an answer key
    const withKey: JobEventRow = { ...toJobEventRow(base), answerKey: "4" };
    // @ts-expect-error counts take numbers only
    const textCount: JobEventRow = { ...toJobEventRow(base), counts: { done: "4", total: 1 } };
    expect([withPrompt, withKey, textCount]).toHaveLength(3);
  });

  test("runtime guard: free text in a stage, run id or counts is refused", () => {
    expect(() => {
      assertCountsOnly(toJobEventRow(base));
    }).not.toThrow();
    expect(() => {
      assertCountsOnly({ ...toJobEventRow(base), stage: "What is the derivative of x^2?" });
    }).toThrow();
    expect(() => {
      assertCountsOnly({ ...toJobEventRow(base), runId: "x".repeat(300) });
    }).toThrow();
    const smuggled = { ...toJobEventRow(base), counts: { done: 1, total: 2, answerKey: "4" } };
    expect(() => {
      assertCountsOnly(smuggled);
    }).toThrow();
    expect(() => {
      assertCountsOnly({ ...toJobEventRow(base), counts: { done: -1, total: 2 } });
    }).toThrow();
    expect(() => {
      assertCountsOnly({ ...toJobEventRow(base), counts: { done: 1.5, total: 2 } });
    }).toThrow();
    expect(() => {
      assertCountsOnly({ ...toJobEventRow(base), extra: "4" } as unknown as JobEventRow);
    }).toThrow();
  });
});

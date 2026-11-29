import { describe, expect, test } from "bun:test";
import type { PastPaperService, QuestionPracticeService } from "@tutorio/learning";
import { confirmPaperFlow, editItemFlow, explainFlow, submitPracticeFlow } from "./past-paper-actions";

const calls: unknown[][] = [];
const record =
  (name: string) =>
  (...args: unknown[]) => {
    calls.push([name, ...args]);
    return Promise.resolve({ ok: true as const, value: null });
  };
const papers = { editItem: record("edit"), confirmPaper: record("confirm") } as unknown as PastPaperService;
const practice = { submit: record("submit"), explain: record("explain") } as unknown as QuestionPracticeService;

describe("past paper flows", () => {
  test("bad input is refused before the service is called", async () => {
    calls.length = 0;
    expect((await editItemFlow(papers, "u", { questionId: "" })).ok).toBe(false);
    expect((await editItemFlow(papers, "u", { questionId: "q", itemType: "banana" })).ok).toBe(false);
    expect((await confirmPaperFlow(papers, "u", {})).ok).toBe(false);
    expect((await submitPracticeFlow(practice, "u", { questionId: "q", response: "x".repeat(4001) })).ok).toBe(false);
    expect((await explainFlow(practice, "u", null)).ok).toBe(false);
    expect(calls).toEqual([]);
  });

  test("the user id comes from the session and a client-supplied one is dropped; an empty marks field clears the marks", async () => {
    calls.length = 0;
    await editItemFlow(papers, "session-user", { questionId: "q1", userId: "someone-else", marks: "", prompt: "New text" });
    expect(calls).toEqual([["edit", "session-user", "q1", { prompt: "New text", marks: null }]]);
  });
});

import { describe, expect, test } from "bun:test";
import { recursionCurriculum } from "@tutorio/content";
import { user, type Db } from "@tutorio/db";
import { createTestDb } from "@tutorio/db/testing";
import { notesPrompt } from "../prompts";
import { exampleView, notesBundle } from "./bundle";

async function setup(): Promise<Db> {
  const db = await createTestDb();
  await db.insert(user).values({ id: "alice", name: "alice", email: "alice@example.com" });
  return db;
}

const envFor = (db: Db) => ({
  db,
  gateway: null as never,
  now: () => new Date("2026-01-01T00:00:00Z"),
  newId: () => "id",
  maxLlmCalls: 60,
  runs: undefined,
  defaultSlug: undefined,
  curriculum: () => Promise.resolve(null),
  forgetCurriculum: () => undefined,
  codeRunner: null,
  onGenerationStats: undefined,
});

describe("notes bundle", () => {
  test("unseen practice prompts and answers never reach the Teacher prompt", async () => {
    const db = await setup();
    const concept = recursionCurriculum.concepts[0];
    if (concept === undefined) throw new Error("no concept");
    const bundle = await notesBundle(envFor(db), { userId: "alice", sessionId: null, budgetExceeded: false }, recursionCurriculum, concept);
    expect(bundle.examples).toHaveLength(0);
    const { user: text } = notesPrompt(bundle);
    const unseen = recursionCurriculum.questions.filter(
      (q) => q.concept_ids.includes(concept.id) && !q.is_transfer && q.answer_type !== "free_text",
    );
    expect(unseen.length).toBeGreaterThan(0);
    for (const q of unseen) {
      expect(text.includes(q.prompt)).toBe(false);
      if (q.answer_type === "exact_value" && q.expected_answer !== undefined) expect(text.includes(q.expected_answer)).toBe(false);
    }
    expect(bundle.knownQuestionIds).toEqual(recursionCurriculum.questions.map((q) => q.id));
    expect(bundle.misconceptions.every((m) => !m.active)).toBe(true);
  });

  test("multiple-choice pool entries render options with the option text as answer", () => {
    const q = recursionCurriculum.questions.find((x) => x.answer_type === "multiple_choice" && x.options !== undefined);
    if (q === undefined || q.options === undefined || q.expected_answer === undefined) throw new Error("no mc question");
    const options = q.options;
    const expected = q.expected_answer;
    const shown = exampleView(q);
    const correct = options.find((o) => o.id === expected)?.text;
    if (correct === undefined) throw new Error("key does not match an option");
    expect(shown.prompt.includes(q.prompt)).toBe(true);
    for (const o of options) expect(shown.prompt.includes(o.text)).toBe(true);
    expect(shown.answer).toBe(correct);
    expect(shown.answer).not.toBe(expected);
  });
});

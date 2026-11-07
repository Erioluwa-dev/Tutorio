import { describe, expect, test } from "bun:test";
import { recursionCurriculum } from "@tutorio/content";
import { adminOverview, decideReview, insertAgentRun, insertFactCard, listPendingReviewItems, queueEntailmentReview, seedCurriculum, user } from "./index";
import { createTestDb } from "./testing";

describe("admin overview", () => {
  test("counts users, reviews and recent agent runs only inside the window", async () => {
    const db = await createTestDb();
    await db.insert(user).values([
      { id: "u1", name: "A", email: "a@example.com" },
      { id: "u2", name: "B", email: "b@example.com" },
    ]);
    const base = { sessionId: null, userId: "u1", traceId: "t", role: "teacher.hint", tier: "fast", provider: "p", model: "m" };
    await insertAgentRun(db, { ...base, status: "succeeded", tokensIn: 10, tokensOut: 5, costEstimate: 0.25 });
    await insertAgentRun(db, { ...base, status: "failed", tokensIn: 1, tokensOut: 0, costEstimate: 0 });
    const since = new Date(Date.now() - 60_000);
    const o = await adminOverview(db, since);
    expect(o.users).toBe(2);
    expect(o.courses).toBe(0);
    expect(o.pendingReviews).toBe(0);
    expect(o.agentRuns).toEqual({ calls: 2, failed: 1, tokens: 16, cost: 0.25 });
    expect((await adminOverview(db, new Date(Date.now() + 60_000))).agentRuns.calls).toBe(0);
  });

  test("pending review items carry the fact and the question, and leave the list once decided", async () => {
    const db = await createTestDb();
    await seedCurriculum(db, recursionCurriculum);
    const card = await insertFactCard(db, { syllabusCode: "S-1", subject: "computing", text: "A base case stops recursion." });
    const q = recursionCurriculum.questions[0];
    if (q === undefined) throw new Error("fixture has no questions");
    const review = await queueEntailmentReview(db, card.id, q.id);
    const items = await listPendingReviewItems(db);
    expect(items).toHaveLength(1);
    expect(items[0]?.factCard.text).toBe("A base case stops recursion.");
    expect(items[0]?.question.id).toBe(q.id);
    expect((await adminOverview(db, new Date(0))).pendingReviews).toBe(1);
    await decideReview(db, review.id, { status: "accepted", reviewer: "admin@example.com" });
    expect(await listPendingReviewItems(db)).toEqual([]);
  });
});

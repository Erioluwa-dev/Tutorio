import { describe, expect, test } from "bun:test";
import { recursionCurriculum } from "@tutorio/content";
import { course, getMasteryRecord, learningSession, recordAttempt, seedCurriculum, user, type Db } from "@tutorio/db";
import { createTestDb } from "@tutorio/db/testing";
import type { Env } from "./env";
import { applyFor, reviewableConcepts, seenQuestions } from "./progress";

const DAY = 86_400_000;
const T0 = Date.parse("2026-01-01T00:00:00Z");
const CONCEPT = "base-case";

async function setup(): Promise<{ db: Db; answer: (questionId: string, at: number) => Promise<void>; env: (at: number) => Env }> {
  const db = await createTestDb();
  await seedCurriculum(db, recursionCurriculum);
  await db.insert(user).values({ id: "alice", name: "alice", email: "alice@example.com" });
  await db.insert(course).values({ id: "course-1", userId: "alice", curriculumId: recursionCurriculum.id });
  await db
    .insert(learningSession)
    .values({ id: "s1", userId: "alice", courseId: "course-1", targetConceptId: CONCEPT, state: "PRACTICE", sessionData: {} as never });
  return {
    db,
    answer: async (questionId, at) => {
      await recordAttempt(db, "alice", { sessionId: "s1", questionId, conceptId: CONCEPT, response: "x", outcome: "correct", gradedBy: "deterministic", createdAt: new Date(T0 + at) });
    },
    env: (at) => ({ now: () => new Date(T0 + at) }) as Env,
  };
}

describe("spaced review", () => {
  test("PROFICIENT schedules a review, which becomes due after 7 days and earns MASTERED when passed", async () => {
    const { db, answer, env } = await setup();
    await answer("bc-identify-1", 0);
    await answer("bc-transfer-1", 60_000);
    expect((await applyFor(env(60_000), db, "alice", CONCEPT, true)).state).toBe("PROFICIENT");
    expect((await getMasteryRecord(db, "alice", CONCEPT))?.nextReviewAt?.getTime()).toBe(T0 + 60_000 + 7 * DAY);

    const seen = await seenQuestions(db, "alice");
    expect(await reviewableConcepts(db, "alice", new Date(T0 + 3 * DAY), recursionCurriculum, seen)).toEqual([]);
    expect(await reviewableConcepts(db, "alice", new Date(T0 + 8 * DAY), recursionCurriculum, seen)).toEqual([CONCEPT]);

    await answer("bc-missing-1", 8 * DAY);
    expect((await applyFor(env(8 * DAY), db, "alice", CONCEPT, true)).state).toBe("MASTERED");
    const record = await getMasteryRecord(db, "alice", CONCEPT);
    expect(record?.state).toBe("MASTERED");
    expect(record?.nextReviewAt?.getTime()).toBe(T0 + 8 * DAY + 21 * DAY);
    expect(await reviewableConcepts(db, "alice", new Date(T0 + 9 * DAY), recursionCurriculum, await seenQuestions(db, "alice"))).toEqual([]);
  });

  test("a review is not offered when the concept has no unseen practice question left", async () => {
    const { db, answer, env } = await setup();
    await answer("bc-identify-1", 0);
    await answer("bc-transfer-1", 60_000);
    await applyFor(env(60_000), db, "alice", CONCEPT, true);
    const everything = { ids: recursionCurriculum.questions.map((q) => q.id), groups: recursionCurriculum.questions.map((q) => q.variant_group) };
    expect(await reviewableConcepts(db, "alice", new Date(T0 + 8 * DAY), recursionCurriculum, everything)).toEqual([]);
  });
});

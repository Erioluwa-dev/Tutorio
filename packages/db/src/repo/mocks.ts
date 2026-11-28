import { and, asc, desc, eq, isNotNull, isNull, lte } from "drizzle-orm";
import type { MockResult } from "@tutorio/core";
import type { Db } from "../client";
import { attempt } from "../schema";
import { mockExam, mockExamItem } from "../schema/mocks";
import { newId } from "./ids";

export async function getActiveMock(db: Db, userId: string, moduleId: string) {
  const [active] = await db
    .select({ exam: mockExam })
    .from(mockExam)
    .where(and(
      eq(mockExam.userId, userId),
      eq(mockExam.moduleId, moduleId),
      eq(mockExam.status, "in_progress"),
    ));
  if (!active) return null;

  const items = await db
    .select()
    .from(mockExamItem)
    .where(eq(mockExamItem.mockId, active.exam.id))
    .orderBy(asc(mockExamItem.position));
  return { exam: active.exam, items };
}

export async function createMock(
  db: Db,
  input: {
    userId: string;
    moduleId: string;
    startedAt: Date;
    deadlineAt: Date;
    durationSec: number;
    blueprint: Record<string, unknown>;
    items: { questionId: string; conceptId: string; marks: number; keyVersion: number }[];
  },
) {
  const id = newId();
  return db.transaction(async (tx) => {
    const [active] = await tx
      .select({ id: mockExam.id })
      .from(mockExam)
      .where(and(
        eq(mockExam.userId, input.userId),
        eq(mockExam.moduleId, input.moduleId),
        eq(mockExam.status, "in_progress"),
      ))
      .for("update");
    if (active) return active.id;

    const [created] = await tx
      .insert(mockExam)
      .values({
        id,
        userId: input.userId,
        moduleId: input.moduleId,
        status: "in_progress",
        itemCount: input.items.length,
        durationSec: input.durationSec,
        startedAt: input.startedAt,
        deadlineAt: input.deadlineAt,
        blueprint: input.blueprint,
      })
      .onConflictDoNothing()
      .returning({ id: mockExam.id });

    if (!created) {
      const [existing] = await tx
        .select({ id: mockExam.id })
        .from(mockExam)
        .where(and(
          eq(mockExam.userId, input.userId),
          eq(mockExam.moduleId, input.moduleId),
          eq(mockExam.status, "in_progress"),
        ));
      return existing?.id ?? null;
    }

    await tx.insert(mockExamItem).values(input.items.map((item, index) => ({
      mockId: id,
      position: index + 1,
      ...item,
    })));
    return id;
  });
}

export async function getMock(db: Db, userId: string, id: string) {
  const [exam] = await db
    .select()
    .from(mockExam)
    .where(and(eq(mockExam.id, id), eq(mockExam.userId, userId)));
  if (!exam) return null;

  const items = await db
    .select()
    .from(mockExamItem)
    .where(eq(mockExamItem.mockId, id))
    .orderBy(asc(mockExamItem.position));
  return { exam, items };
}

export async function saveMockResponse(
  db: Db,
  input: { userId: string; mockId: string; position: number; response: string; now: () => Date },
) {
  return db.transaction(async (tx) => {
    const [exam] = await tx
      .select()
      .from(mockExam)
      .where(and(eq(mockExam.id, input.mockId), eq(mockExam.userId, input.userId)))
      .for("update");
    const current = input.now();
    if (!exam || exam.status !== "in_progress" || exam.deadlineAt <= current) return null;

    const [saved] = await tx
      .update(mockExamItem)
      .set({ response: input.response, answeredAt: current })
      .where(and(
        eq(mockExamItem.mockId, input.mockId),
        eq(mockExamItem.position, input.position),
      ))
      .returning();
    return saved ?? null;
  });
}

export async function flagMockItem(
  db: Db,
  input: { userId: string; mockId: string; position: number; flagged: boolean; now: () => Date },
) {
  return db.transaction(async (tx) => {
    const [exam] = await tx
      .select()
      .from(mockExam)
      .where(and(eq(mockExam.id, input.mockId), eq(mockExam.userId, input.userId)))
      .for("update");
    const current = input.now();
    if (!exam || exam.status !== "in_progress" || exam.deadlineAt <= current) return null;

    const [saved] = await tx
      .update(mockExamItem)
      .set({ flagged: input.flagged })
      .where(and(
        eq(mockExamItem.mockId, input.mockId),
        eq(mockExamItem.position, input.position),
      ))
      .returning();
    return saved ?? null;
  });
}

export async function claimMockSubmission(db: Db, id: string, now: Date, force = false) {
  const [claimed] = await db
    .update(mockExam)
    .set({ status: "submitted", submittedAt: now })
    .where(and(
      eq(mockExam.id, id),
      eq(mockExam.status, "in_progress"),
      force ? undefined : lte(mockExam.deadlineAt, now),
    ))
    .returning();
  return claimed ?? null;
}

export async function finishMock(
  db: Db,
  id: string,
  input: { score: number; maxScore: number; result: MockResult },
) {
  await db
    .update(mockExam)
    .set({ score: input.score, maxScore: input.maxScore, result: input.result })
    .where(and(
      eq(mockExam.id, id),
      eq(mockExam.status, "submitted"),
      isNull(mockExam.result),
    ));
}

export async function dueMocks(db: Db, now: Date, limit = 100) {
  return db
    .select({ id: mockExam.id })
    .from(mockExam)
    .where(and(eq(mockExam.status, "in_progress"), lte(mockExam.deadlineAt, now)))
    .limit(limit);
}

export async function pendingMockResults(db: Db, limit = 50) {
  return db
    .select({ id: mockExam.id, userId: mockExam.userId })
    .from(mockExam)
    .where(and(eq(mockExam.status, "submitted"), isNull(mockExam.result)))
    .limit(limit);
}

export async function linkMockAttempt(db: Db, mockId: string, position: number, attemptId: string) {
  await db
    .update(mockExamItem)
    .set({ attemptId })
    .where(and(
      eq(mockExamItem.mockId, mockId),
      eq(mockExamItem.position, position),
      isNull(mockExamItem.attemptId),
    ));
}

export async function getMockAttempt(db: Db, mockId: string, position: number) {
  const [row] = await db
    .select({ attempt })
    .from(mockExamItem)
    .innerJoin(attempt, eq(attempt.id, mockExamItem.attemptId))
    .where(and(eq(mockExamItem.mockId, mockId), eq(mockExamItem.position, position)));
  return row?.attempt ?? null;
}

/** Latest completed result for this learner and module; never returns another student's exam. */
export async function getLatestMockResult(db: Db, userId: string, moduleId: string) {
  const [row] = await db
    .select({ result: mockExam.result })
    .from(mockExam)
    .where(and(
      eq(mockExam.userId, userId),
      eq(mockExam.moduleId, moduleId),
      eq(mockExam.status, "submitted"),
      isNotNull(mockExam.result),
    ))
    .orderBy(desc(mockExam.submittedAt))
    .limit(1);
  return row?.result ?? null;
}

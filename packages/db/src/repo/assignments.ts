import { and, asc, eq, isNull } from "drizzle-orm";
import type { Db } from "../client";
import { assignment, assignmentItem } from "../schema/assignments";
import { newId } from "./ids";

export type AssignmentRow = typeof assignment.$inferSelect;
export type AssignmentItemRow = typeof assignmentItem.$inferSelect;

export async function createAssignment(db: Db, input: { userId: string; moduleId: string; uploadId?: string | null; title: string; questionIds: readonly string[]; status?: "review" | "ready" }, now: Date): Promise<AssignmentRow> {
  return db.transaction(async (tx) => {
    const id = newId();
    await tx.insert(assignment).values({ id, userId: input.userId, moduleId: input.moduleId, uploadId: input.uploadId ?? null, title: input.title, status: input.status ?? "ready", createdAt: now, updatedAt: now });
    for (const [position, questionId] of input.questionIds.entries()) await tx.insert(assignmentItem).values({ id: newId(), assignmentId: id, position, questionId, createdAt: now });
    const [row] = await tx.select().from(assignment).where(eq(assignment.id, id));
    if (row === undefined) throw new Error("assignment insert returned no row");
    return row;
  });
}

export async function getAssignment(db: Db, userId: string, assignmentId: string): Promise<AssignmentRow | null> {
  const [row] = await db.select().from(assignment).where(and(eq(assignment.id, assignmentId), eq(assignment.userId, userId)));
  return row ?? null;
}

export async function listAssignments(db: Db, userId: string, moduleId: string): Promise<AssignmentRow[]> {
  return db.select().from(assignment).where(and(eq(assignment.userId, userId), eq(assignment.moduleId, moduleId))).orderBy(asc(assignment.createdAt));
}

export async function listAssignmentItems(db: Db, userId: string, assignmentId: string): Promise<AssignmentItemRow[]> {
  const [owned] = await db.select({ id: assignment.id }).from(assignment).where(and(eq(assignment.id, assignmentId), eq(assignment.userId, userId)));
  if (owned === undefined) return [];
  return db.select().from(assignmentItem).where(eq(assignmentItem.assignmentId, assignmentId)).orderBy(asc(assignmentItem.position));
}

export async function updateAssignmentMode(db: Db, userId: string, assignmentId: string, mode: "guided" | "help", now: Date): Promise<boolean> {
  const rows = await db.update(assignment).set({ mode, updatedAt: now }).where(and(eq(assignment.id, assignmentId), eq(assignment.userId, userId), eq(assignment.status, "ready"), isNull(assignment.modeLockedBy))).returning({ id: assignment.id });
  return rows.length > 0;
}

export async function markAssignmentHelpViewed(db: Db, userId: string, assignmentId: string, questionId: string, now: Date): Promise<boolean> {
  const [owned] = await db.select({ id: assignment.id }).from(assignment).where(and(eq(assignment.id, assignmentId), eq(assignment.userId, userId), eq(assignment.status, "ready")));
  if (owned === undefined) return false;
  const rows = await db.update(assignmentItem).set({ helpViewedAt: now }).where(and(eq(assignmentItem.assignmentId, assignmentId), eq(assignmentItem.questionId, questionId))).returning({ id: assignmentItem.id });
  return rows.length > 0;
}

export async function getAssignmentItem(db: Db, userId: string, assignmentId: string, questionId: string): Promise<AssignmentItemRow | null> {
  const [row] = await db.select({ item: assignmentItem }).from(assignmentItem).innerJoin(assignment, eq(assignment.id, assignmentItem.assignmentId)).where(and(eq(assignment.userId, userId), eq(assignment.id, assignmentId), eq(assignmentItem.questionId, questionId)));
  return row?.item ?? null;
}

/** A help exposure is sticky across mode changes, so generic practice routes cannot lower its hint level. */
export async function getAssignmentQuestionState(db: Db, userId: string, questionId: string): Promise<{ assignmentId: string; mode: "guided" | "help"; helpViewedAt: Date | null; hintsUsed: number } | null> {
  const [row] = await db.select({ assignmentId: assignment.id, mode: assignment.mode, helpViewedAt: assignmentItem.helpViewedAt, hintsUsed: assignmentItem.hintsUsed }).from(assignmentItem).innerJoin(assignment, eq(assignment.id, assignmentItem.assignmentId)).where(and(eq(assignment.userId, userId), eq(assignmentItem.questionId, questionId), eq(assignment.status, "ready")));
  return row ?? null;
}

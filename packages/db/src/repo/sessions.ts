import { and, eq } from "drizzle-orm";
import type { SessionState } from "@tutorio/core";
import type { Db } from "../client";
import { course, learningSession } from "../schema";
import { newId } from "./ids";

type Confidence = "low" | "medium" | "high";

export interface CourseInput {
  curriculumId: string;
  selfReportedConfidence?: Confidence;
  level?: string;
  targetDate?: Date;
}

export async function createCourse(db: Db, userId: string, input: CourseInput): Promise<typeof course.$inferSelect> {
  const [row] = await db
    .insert(course)
    .values({
      id: newId(),
      userId,
      curriculumId: input.curriculumId,
      selfReportedConfidence: input.selfReportedConfidence ?? null,
      level: input.level ?? null,
      targetDate: input.targetDate ?? null,
    })
    .returning();
  if (row === undefined) throw new Error("course insert returned no row");
  return row;
}

export interface StoredSession {
  id: string;
  userId: string;
  courseId: string;
  targetConceptId: string;
  state: SessionState;
  version: number;
  startedAt: Date;
  completedAt: Date | null;
}

const toStored = (r: typeof learningSession.$inferSelect): StoredSession => ({
  id: r.id,
  userId: r.userId,
  courseId: r.courseId,
  targetConceptId: r.targetConceptId,
  state: { ...r.sessionData, status: r.state },
  version: r.version,
  startedAt: r.startedAt,
  completedAt: r.completedAt,
});

const split = (s: SessionState): { state: SessionState["status"]; sessionData: Omit<SessionState, "status"> } => {
  const { status, ...rest } = s;
  return { state: status, sessionData: rest };
};

export async function createSession(
  db: Db,
  userId: string,
  input: { courseId: string; targetConceptId: string; state: SessionState },
): Promise<StoredSession | null> {
  // The course must belong to this user, otherwise a session could be attached to someone else's course.
  const [owned] = await db.select({ id: course.id }).from(course).where(and(eq(course.id, input.courseId), eq(course.userId, userId)));
  if (owned === undefined) return null;
  const [row] = await db
    .insert(learningSession)
    .values({ id: newId(), userId, courseId: input.courseId, targetConceptId: input.targetConceptId, ...split(input.state) })
    .returning();
  if (row === undefined) throw new Error("session insert returned no row");
  return toStored(row);
}

export async function getSession(db: Db, userId: string, sessionId: string): Promise<StoredSession | null> {
  const [row] = await db
    .select()
    .from(learningSession)
    .where(and(eq(learningSession.id, sessionId), eq(learningSession.userId, userId)));
  return row === undefined ? null : toStored(row);
}

export type SaveSessionResult = { ok: true; version: number } | { ok: false; reason: "stale" | "not_found" };

/** Writes only if the stored version equals expectedVersion; callers retry from a fresh read on "stale". */
export async function saveSessionState(
  db: Db,
  userId: string,
  sessionId: string,
  expectedVersion: number,
  state: SessionState,
  now: Date = new Date(),
): Promise<SaveSessionResult> {
  const updated = await db
    .update(learningSession)
    .set({
      ...split(state),
      version: expectedVersion + 1,
      completedAt: state.status === "COMPLETED" ? now : null,
    })
    .where(and(eq(learningSession.id, sessionId), eq(learningSession.userId, userId), eq(learningSession.version, expectedVersion)))
    .returning({ version: learningSession.version });
  if (updated[0] !== undefined) return { ok: true, version: updated[0].version };
  const exists = await getSession(db, userId, sessionId);
  return { ok: false, reason: exists === null ? "not_found" : "stale" };
}

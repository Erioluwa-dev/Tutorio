import { and, asc, eq, gt, sql } from "drizzle-orm";
import type { Db } from "../client";
import { concept, contentReport, learningSession, studyNote, user } from "../schema";
import { newId } from "./ids";

export type ContentReportKind = (typeof contentReport.$inferInsert)["kind"];
export type ContentReportReason = (typeof contentReport.$inferInsert)["reason"];
export type ContentReportDecision = "reviewed" | "dismissed";

export interface ContentReportInput {
  kind: ContentReportKind;
  /** What is being reported, built by the caller (for example `notes:<noteId>`). One open report per student and key. */
  targetKey: string;
  sessionId: string | null;
  conceptId: string | null;
  noteId: string | null;
  excerpt: string | null;
  reason: ContentReportReason;
  note: string | null;
}

export type ContentReportOutcome = "created" | "duplicate" | "limit" | "not_found";

/**
 * Files a report about teaching text, feedback, a tutor reply or a study note. The student row is locked first so
 * concurrent reports cannot slip past the daily limit; a second open report of the same target is a no-op.
 * Any session or note named must belong to the student, and any concept must exist.
 */
export async function submitContentReport(
  db: Db,
  userId: string,
  input: ContentReportInput,
  limit: { perDay: number; since: Date },
  now: Date,
): Promise<ContentReportOutcome> {
  return db.transaction(async (tx) => {
    const [owner] = await tx.select({ id: user.id }).from(user).where(eq(user.id, userId)).for("update");
    if (owner === undefined) return "not_found";
    if (input.sessionId !== null) {
      const [s] = await tx
        .select({ id: learningSession.id })
        .from(learningSession)
        .where(and(eq(learningSession.id, input.sessionId), eq(learningSession.userId, userId)));
      if (s === undefined) return "not_found";
    }
    if (input.noteId !== null) {
      const [n] = await tx
        .select({ id: studyNote.id })
        .from(studyNote)
        .where(and(eq(studyNote.id, input.noteId), eq(studyNote.userId, userId)));
      if (n === undefined) return "not_found";
    }
    if (input.conceptId !== null) {
      const [c] = await tx.select({ id: concept.id }).from(concept).where(eq(concept.id, input.conceptId));
      if (c === undefined) return "not_found";
    }
    const [existing] = await tx
      .select({ id: contentReport.id })
      .from(contentReport)
      .where(and(eq(contentReport.userId, userId), eq(contentReport.targetKey, input.targetKey), eq(contentReport.status, "open")));
    if (existing !== undefined) return "duplicate";
    const [recent] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(contentReport)
      .where(and(eq(contentReport.userId, userId), gt(contentReport.createdAt, limit.since)));
    if ((recent?.n ?? 0) >= limit.perDay) return "limit";
    await tx.insert(contentReport).values({ ...input, id: newId(), userId, createdAt: now });
    return "created";
  });
}

/** One open content report with what a reviewer needs. Never names the student. */
export interface OpenContentReport {
  id: string;
  kind: ContentReportKind;
  reason: ContentReportReason;
  conceptName: string | null;
  /** The reported part (for a tutor reply, the reply); null when the student did not select anything. */
  excerpt: string | null;
  note: string | null;
  /** For a study note, its summary line, so the reviewer sees what the note says. */
  noteSummary: string | null;
  sessionId: string | null;
  createdAt: Date;
}

/** Open reports, oldest first. */
export async function listOpenContentReports(db: Db, limit = 50): Promise<OpenContentReport[]> {
  const rows = await db
    .select({
      id: contentReport.id,
      kind: contentReport.kind,
      reason: contentReport.reason,
      conceptName: concept.name,
      excerpt: contentReport.excerpt,
      note: contentReport.note,
      noteSummary: sql<string | null>`${studyNote.content}->>'tldr'`,
      sessionId: contentReport.sessionId,
      createdAt: contentReport.createdAt,
    })
    .from(contentReport)
    .leftJoin(concept, eq(concept.id, contentReport.conceptId))
    .leftJoin(studyNote, eq(studyNote.id, contentReport.noteId))
    .where(eq(contentReport.status, "open"))
    .orderBy(asc(contentReport.createdAt), asc(contentReport.id))
    .limit(limit);
  return rows;
}

/** Records a reviewer's decision on one open report. False if it was already decided or does not exist. */
export async function decideContentReport(db: Db, reportId: string, status: ContentReportDecision, reviewer: string, now: Date): Promise<boolean> {
  const rows = await db
    .update(contentReport)
    .set({ status, reviewer, reviewedAt: now })
    .where(and(eq(contentReport.id, reportId), eq(contentReport.status, "open")))
    .returning({ id: contentReport.id });
  return rows.length > 0;
}

export async function countOpenContentReports(db: Db): Promise<number> {
  const [row] = await db.select({ n: sql<number>`count(*)::int` }).from(contentReport).where(eq(contentReport.status, "open"));
  return row?.n ?? 0;
}

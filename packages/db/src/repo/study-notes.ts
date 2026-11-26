import { and, asc, eq, isNull, lte, or, sql } from "drizzle-orm";
import type { Db } from "../client";
import { studyNote } from "../schema";
import { newId } from "./ids";

export type StudyNoteRow = typeof studyNote.$inferSelect;
type NewStudyNote = Omit<typeof studyNote.$inferInsert, "id" | "userId" | "createdAt" | "updatedAt" | "courseId" | "content"> & (
  | { courseId?: null; content: Extract<StudyNoteRow["content"], { schemaVersion: 1 }> }
  | { courseId: string; content: Extract<StudyNoteRow["content"], { schemaVersion: 2 }> }
);

/** The requested course wins. Only a source-free v1 note can serve as the legacy fallback. */
export async function getStudyNote(db: Db, userId: string, conceptId: string, courseId?: string): Promise<StudyNoteRow | null> {
  const legacy = and(isNull(studyNote.courseId), sql`${studyNote.content}->>'schemaVersion' = '1'`);
  const [row] = await db
    .select()
    .from(studyNote)
    .where(and(
      eq(studyNote.userId, userId),
      eq(studyNote.conceptId, conceptId),
      courseId === undefined ? legacy : or(eq(studyNote.courseId, courseId), legacy),
    ))
    .orderBy(asc(sql`${studyNote.courseId} is null`))
    .limit(1);
  return row ?? null;
}

export async function listStudyNotes(db: Db, userId: string): Promise<StudyNoteRow[]> {
  return db.select().from(studyNote).where(eq(studyNote.userId, userId)).orderBy(asc(studyNote.updatedAt), asc(studyNote.id));
}

export async function upsertStudyNote(db: Db, userId: string, input: NewStudyNote, now: Date): Promise<StudyNoteRow> {
  const courseId = input.courseId ?? undefined;
  const buildOrder = input.buildOrder ?? 0;
  const newest = lte(studyNote.buildOrder, buildOrder);
  const previousFallback = sql`${studyNote.content}->>'fallback' = 'true'`;
  const [row] = await db
    .insert(studyNote)
    .values({ ...input, id: newId(), userId, updatedAt: now })
    .onConflictDoUpdate({
      target: courseId === undefined
        ? [studyNote.userId, studyNote.conceptId]
        : [studyNote.userId, studyNote.courseId, studyNote.conceptId],
      ...(courseId === undefined && { targetWhere: isNull(studyNote.courseId) }),
      // A fallback never replaces a good result. Among good results the later reservation wins.
      setWhere: input.content.fallback
        ? sql`${newest} and ${previousFallback}`
        : sql`${newest} or ${previousFallback}`,
      set: {
        content: input.content,
        visual: input.visual ?? null,
        groundedHash: input.groundedHash,
        model: input.model ?? null,
        traceId: input.traceId ?? null,
        buildOrder,
        updatedAt: now,
      },
    })
    .returning();
  if (row !== undefined) return row;
  const retained = await getStudyNote(db, userId, input.conceptId, courseId);
  if (retained !== null) return retained;
  throw new Error("study note upsert returned no row");
}

/** A read can remove stale citations without changing generation time or overwriting a concurrent rebuild. */
export async function pruneStudyNoteCitations(db: Db, stored: StudyNoteRow, content: StudyNoteRow["content"]): Promise<void> {
  await db.update(studyNote).set({ content }).where(and(
    eq(studyNote.id, stored.id),
    eq(studyNote.userId, stored.userId),
    eq(studyNote.buildOrder, stored.buildOrder),
    eq(studyNote.groundedHash, stored.groundedHash),
    eq(studyNote.content, stored.content),
  ));
}

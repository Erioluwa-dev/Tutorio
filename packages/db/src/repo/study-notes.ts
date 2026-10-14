import { and, asc, eq } from "drizzle-orm";
import type { Db } from "../client";
import { studyNote } from "../schema";
import { newId } from "./ids";

export type StudyNoteRow = typeof studyNote.$inferSelect;
type NewStudyNote = Omit<typeof studyNote.$inferInsert, "id" | "createdAt" | "updatedAt">;

export async function getStudyNote(db: Db, userId: string, conceptId: string): Promise<StudyNoteRow | null> {
  const [row] = await db
    .select()
    .from(studyNote)
    .where(and(eq(studyNote.userId, userId), eq(studyNote.conceptId, conceptId)));
  return row ?? null;
}

export async function listStudyNotes(db: Db, userId: string): Promise<StudyNoteRow[]> {
  return db.select().from(studyNote).where(eq(studyNote.userId, userId)).orderBy(asc(studyNote.updatedAt), asc(studyNote.id));
}

export async function upsertStudyNote(db: Db, userId: string, input: Omit<NewStudyNote, "userId">, now: Date): Promise<StudyNoteRow> {
  const [row] = await db
    .insert(studyNote)
    .values({ ...input, id: newId(), userId })
    .onConflictDoUpdate({
      target: [studyNote.userId, studyNote.conceptId],
      set: {
        content: input.content,
        visual: input.visual ?? null,
        groundedHash: input.groundedHash,
        model: input.model ?? null,
        traceId: input.traceId ?? null,
        updatedAt: now,
      },
    })
    .returning();
  if (row === undefined) throw new Error("study note upsert returned no row");
  return row;
}

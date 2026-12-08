import { and, eq, isNull, lte, ne, or, sql } from "drizzle-orm";
import type { Db } from "../client";
import { attempt, classDrop, question } from "../schema";
import { moduleSheet, type ModuleSheetKind } from "../schema/material-pages";
import { newId } from "./ids";

export type ModuleSheetRow = typeof moduleSheet.$inferSelect;

interface SheetKey {
  userId: string;
  moduleId: string;
  outlineTopic: number | null;
  /** Set for a class drop's notes (CD-007); the sheet is then kind "class" and has no outline topic. */
  dropId?: string;
}

function sheetKind(key: SheetKey): ModuleSheetKind {
  if (key.dropId !== undefined) return "class";
  return key.outlineTopic === null ? "summary" : "revision";
}

function sheetKey(key: SheetKey) {
  return and(
    eq(moduleSheet.userId, key.userId),
    eq(moduleSheet.moduleId, key.moduleId),
    eq(moduleSheet.kind, sheetKind(key)),
    key.dropId === undefined ? isNull(moduleSheet.dropId) : eq(moduleSheet.dropId, key.dropId),
    key.outlineTopic === null ? isNull(moduleSheet.outlineTopic) : eq(moduleSheet.outlineTopic, key.outlineTopic),
  );
}

export async function getModuleSheet(db: Db, key: SheetKey): Promise<ModuleSheetRow | null> {
  const [row] = await db.select().from(moduleSheet).where(sheetKey(key));
  return row ?? null;
}

export async function upsertModuleSheet(
  db: Db,
  key: SheetKey,
  input: Pick<ModuleSheetRow, "content" | "groundedHash" | "traceId" | "buildOrder">,
  now: Date,
): Promise<ModuleSheetRow> {
  return db.transaction(async (tx) => {
    // The unique index coalesces the null summary topic. An update keeps the existing id and creation time.
    const [inserted] = await tx.insert(moduleSheet)
      .values({ ...key, ...input, id: newId(), kind: sheetKind(key), createdAt: now, updatedAt: now })
      .onConflictDoNothing().returning();
    if (inserted !== undefined) return inserted;
    const newest = lte(moduleSheet.buildOrder, input.buildOrder);
    const previousFallback = sql`${moduleSheet.content}->>'fallback' = 'true'`;
    const [updated] = await tx.update(moduleSheet).set({ ...input, updatedAt: now }).where(and(
      sheetKey(key),
      input.content.fallback ? and(newest, previousFallback) : or(newest, previousFallback),
    )).returning();
    if (updated !== undefined) return updated;
    const retained = await getModuleSheet(tx, key);
    if (retained !== null) return retained;
    throw new Error("module sheet upsert returned no row");
  });
}

/** A drop's class notes. The drop must be the student's own: the key carries the owner and the row is never read by drop id alone. */
export async function getDropSheet(db: Db, userId: string, moduleId: string, dropId: string): Promise<ModuleSheetRow | null> {
  return getModuleSheet(db, { userId, moduleId, outlineTopic: null, dropId });
}

export async function upsertDropSheet(
  db: Db,
  userId: string,
  moduleId: string,
  dropId: string,
  input: Pick<ModuleSheetRow, "content" | "groundedHash" | "traceId" | "buildOrder">,
  now: Date,
): Promise<ModuleSheetRow | null> {
  const [owned] = await db.select({ id: classDrop.id }).from(classDrop)
    .where(and(eq(classDrop.id, dropId), eq(classDrop.userId, userId), eq(classDrop.moduleId, moduleId)));
  if (owned === undefined) return null;
  return upsertModuleSheet(db, { userId, moduleId, outlineTopic: null, dropId }, input, now);
}

export async function pruneModuleSheetCitations(db: Db, stored: ModuleSheetRow, content: ModuleSheetRow["content"]): Promise<void> {
  await db.update(moduleSheet).set({ content }).where(and(
    eq(moduleSheet.id, stored.id),
    eq(moduleSheet.userId, stored.userId),
    eq(moduleSheet.buildOrder, stored.buildOrder),
    eq(moduleSheet.groundedHash, stored.groundedHash),
    eq(moduleSheet.content, stored.content),
  ));
}

/** A recorded skip does not count as an answer when choosing which keys a sheet must protect. */
export async function answeredModuleQuestions(db: Db, userId: string, curriculumId: string, skipResponse: string): Promise<Set<string>> {
  const rows = await db.selectDistinct({ id: attempt.questionId })
    .from(attempt)
    .innerJoin(question, eq(question.id, attempt.questionId))
    .where(and(
      eq(attempt.userId, userId),
      eq(question.curriculumId, curriculumId),
      ne(attempt.response, skipResponse),
      sql`btrim(${attempt.response}) <> ''`,
    ));
  return new Set(rows.map((row) => row.id));
}

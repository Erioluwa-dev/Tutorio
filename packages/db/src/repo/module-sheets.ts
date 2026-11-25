import { and, eq, isNull, ne, sql } from "drizzle-orm";
import type { Db } from "../client";
import { attempt, question } from "../schema";
import { moduleSheet, type ModuleSheetKind } from "../schema/material-pages";
import { newId } from "./ids";

export type ModuleSheetRow = typeof moduleSheet.$inferSelect;

interface SheetKey {
  userId: string;
  moduleId: string;
  outlineTopic: number | null;
}

function sheetKind(outlineTopic: number | null): ModuleSheetKind {
  return outlineTopic === null ? "summary" : "revision";
}

function sheetKey(key: SheetKey) {
  return and(
    eq(moduleSheet.userId, key.userId),
    eq(moduleSheet.moduleId, key.moduleId),
    eq(moduleSheet.kind, sheetKind(key.outlineTopic)),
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
  input: Pick<ModuleSheetRow, "content" | "groundedHash" | "traceId">,
  now: Date,
): Promise<ModuleSheetRow> {
  return db.transaction(async (tx) => {
    // The unique index coalesces the null summary topic. An update keeps the existing id and creation time.
    const [inserted] = await tx.insert(moduleSheet)
      .values({ ...key, ...input, id: newId(), kind: sheetKind(key.outlineTopic), createdAt: now, updatedAt: now })
      .onConflictDoNothing().returning();
    if (inserted !== undefined) return inserted;
    const [updated] = await tx.update(moduleSheet).set({ ...input, updatedAt: now }).where(and(
      sheetKey(key),
      input.content.fallback ? sql`${moduleSheet.content}->>'fallback' = 'true'` : undefined,
    )).returning();
    if (updated !== undefined) return updated;
    if (input.content.fallback) {
      const retained = await getModuleSheet(tx, key);
      if (retained !== null) return retained;
    }
    throw new Error("module sheet upsert returned no row");
  });
}

export async function pruneModuleSheetCitations(db: Db, stored: ModuleSheetRow, content: ModuleSheetRow["content"]): Promise<void> {
  await db.update(moduleSheet).set({ content }).where(and(
    eq(moduleSheet.id, stored.id),
    eq(moduleSheet.userId, stored.userId),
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

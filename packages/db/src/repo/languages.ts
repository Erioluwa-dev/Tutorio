import { and, eq, isNull } from "drizzle-orm";
import type { CodeLanguage } from "@tutorio/core";
import type { Db } from "../client";
import { module, moduleEnrolment } from "../schema";
import { moduleLanguage, moduleLanguageChoice } from "../schema/languages";

export async function listModuleLanguages(db: Db, moduleId: string): Promise<CodeLanguage[]> {
  return (await db.select({ language: moduleLanguage.language }).from(moduleLanguage).where(eq(moduleLanguage.moduleId, moduleId)).orderBy(moduleLanguage.position)).map((r) => r.language);
}

/** Idempotent catalogue configuration. Codes absent from the confirmed catalogue (for example CSC106) are skipped. */
export async function seedModuleLanguages(db: Db, config: readonly { institution: string; code: string; languages: readonly CodeLanguage[] }[]): Promise<void> {
  await db.transaction(async (tx) => { for (const item of config) {
    const [mod] = await tx.select({ id: module.id }).from(module).where(and(isNull(module.ownerUserId), eq(module.institution, item.institution), eq(module.code, item.code)));
    if (mod === undefined) continue;
    await tx.delete(moduleLanguage).where(eq(moduleLanguage.moduleId, mod.id));
    if (item.languages.length > 0) await tx.insert(moduleLanguage).values(item.languages.map((language, position) => ({ moduleId: mod.id, language, position })));
  } });
}

export async function getModuleLanguageChoice(db: Db, userId: string, moduleId: string): Promise<CodeLanguage | null> {
  const [row] = await db.select({ language: moduleLanguageChoice.language }).from(moduleLanguageChoice)
    .where(and(eq(moduleLanguageChoice.userId, userId), eq(moduleLanguageChoice.moduleId, moduleId)));
  return row?.language ?? null;
}

/** A learner may only choose an available language for a module they are currently enrolled in. */
export async function setModuleLanguageChoice(db: Db, userId: string, moduleId: string, language: CodeLanguage): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [available] = await tx.select({ language: moduleLanguage.language }).from(moduleLanguage)
      .innerJoin(moduleEnrolment, and(eq(moduleEnrolment.moduleId, moduleLanguage.moduleId), eq(moduleEnrolment.userId, userId)))
      .where(and(eq(moduleLanguage.moduleId, moduleId), eq(moduleLanguage.language, language)))
      .for("key share");
    if (available === undefined) return false;
    await tx.insert(moduleLanguageChoice).values({ userId, moduleId, language }).onConflictDoUpdate({
      target: [moduleLanguageChoice.userId, moduleLanguageChoice.moduleId], set: { language, updatedAt: new Date() },
    });
    return true;
  });
}

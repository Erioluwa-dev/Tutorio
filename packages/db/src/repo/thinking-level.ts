import { eq } from "drizzle-orm";
import type { Db } from "../client";
import { userProfile } from "../schema";

/** Mirrors `ThinkingLevel` in @tutorio/ai (this package does not depend on it); the column's check constraint holds the same list. */
export type StoredThinkingLevel = "low" | "auto" | "high";
const LEVELS: readonly StoredThinkingLevel[] = ["low", "auto", "high"];

/** The student's thinking level. No profile row yet means Auto. Call only on the server, with the signed-in user's id. */
export async function getThinkingLevel(db: Db, userId: string): Promise<StoredThinkingLevel> {
  const [row] = await db.select({ level: userProfile.thinkingLevel }).from(userProfile).where(eq(userProfile.userId, userId));
  return LEVELS.find((l) => l === row?.level) ?? "auto";
}

/** Stores the level, creating the profile row on first use. Returns false for a value that is not one of the three. */
export async function setThinkingLevel(db: Db, userId: string, level: string): Promise<boolean> {
  const valid = LEVELS.find((l) => l === level);
  if (valid === undefined) return false;
  await db
    .insert(userProfile)
    .values({ userId, thinkingLevel: valid })
    .onConflictDoUpdate({ target: userProfile.userId, set: { thinkingLevel: valid } });
  return true;
}

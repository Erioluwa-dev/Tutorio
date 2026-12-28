import { THINKING_LEVELS, type ThinkingLevel } from "@tutorio/ai";
import { setThinkingLevel, type Db } from "@tutorio/db";
import { z } from "zod";
import type { Outcome } from "./learning-actions";

const levelSchema = z.object({ level: z.enum(THINKING_LEVELS) });

/**
 * Saves the signed-in student's thinking level (D-39). The user id comes from the session, never from the request, and
 * jobs read the level back from the database, so a client cannot choose a level for a job or for another student.
 */
export async function setThinkingLevelFlow(db: Db, userId: string, raw: unknown): Promise<Outcome<ThinkingLevel>> {
  const parsed = levelSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, message: "Please try again." };
  await setThinkingLevel(db, userId, parsed.data.level);
  return { ok: true, value: parsed.data.level };
}

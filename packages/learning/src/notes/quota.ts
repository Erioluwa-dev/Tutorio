import { reserveNoteGeneration } from "@tutorio/db";
import { ROLES } from "../agents";
import type { Env } from "../env";

export const NOTES_ROLE = ROLES.notes;
export const SHEET_ROLE = "notes.sheet";
export const NOTES_DAILY_LIMIT = 10;

export async function reserveNotesCall(env: Pick<Env, "db" | "newId">, userId: string, now: Date): Promise<string | null> {
  const traceId = env.newId();
  const reserved = await reserveNoteGeneration(env.db, userId, traceId, [NOTES_ROLE, SHEET_ROLE], NOTES_DAILY_LIMIT, now);
  return reserved ? traceId : null;
}

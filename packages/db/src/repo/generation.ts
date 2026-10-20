import { and, eq, gt, sql } from "drizzle-orm";
import type { Db } from "../client";
import { courseGenerationAttempt, user } from "../schema";
import { newId } from "./ids";

/**
 * Reserves one attempt in a rolling window before any provider call. Locking the user row
 * serializes reservations across requests and app processes; no lock spans model work.
 * Reservations are retained on failure because those attempts also consume provider quota.
 */
export async function reserveCourseGeneration(db: Db, userId: string, since: Date, limit: number, now: Date): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [owned] = await tx.select({ id: user.id }).from(user).where(eq(user.id, userId)).for("update");
    if (owned === undefined) return false;
    const [count] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(courseGenerationAttempt)
      .where(and(eq(courseGenerationAttempt.userId, userId), gt(courseGenerationAttempt.createdAt, since)));
    if ((count?.n ?? 0) >= limit) return false;
    await tx.insert(courseGenerationAttempt).values({ id: newId(), userId, createdAt: now });
    return true;
  });
}

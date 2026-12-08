import { and, eq, gt, min } from "drizzle-orm";
import type { Db } from "../client";
import { courseGenerationAttempt } from "../schema";
import { newId } from "./ids";
import { countAttemptsSince, reserveRollingQuota } from "./quota";

/**
 * Reserves one attempt in a rolling window before any provider call. Locking the user row
 * serializes reservations across requests and app processes; no lock spans model work.
 * Reservations are retained on failure because those attempts also consume provider quota; a `key` makes a repeat
 * reservation for the same job a no-op, so a paused job that resumes still uses one attempt.
 */
export async function reserveCourseGeneration(db: Db, userId: string, since: Date, limit: number, now: Date, key?: string): Promise<boolean> {
  // A keyed reservation (a background job's id) is stored under a derived row id, so reserving again for the same key,
  // as a resumed job does, finds its own row and uses no second attempt. The id carries the user so keys never clash
  // across users. No new column: the primary key is the idempotency check, made under the same user-row lock.
  const id = key === undefined ? newId() : `${userId}:${key}`;
  return reserveRollingQuota(db, userId, {
    hasRoom: async (tx) => {
      if (key !== undefined) {
        const [held] = await tx.select({ id: courseGenerationAttempt.id }).from(courseGenerationAttempt).where(eq(courseGenerationAttempt.id, id));
        if (held !== undefined) return true;
      }
      return (await countAttemptsSince(tx, courseGenerationAttempt, userId, since)) < limit;
    },
    record: async (tx) => {
      await tx.insert(courseGenerationAttempt).values({ id, userId, createdAt: now }).onConflictDoNothing({ target: courseGenerationAttempt.id });
    },
  });
}

/**
 * When the oldest attempt inside the rolling window ages out, which is when one more attempt becomes possible
 * if the window is full. Null when the window holds no attempts.
 */
export async function oldestCourseGenerationSince(db: Db, userId: string, since: Date): Promise<Date | null> {
  const [row] = await db
    .select({ at: min(courseGenerationAttempt.createdAt) })
    .from(courseGenerationAttempt)
    .where(and(eq(courseGenerationAttempt.userId, userId), gt(courseGenerationAttempt.createdAt, since)));
  return row?.at ?? null;
}

import { and, eq, gt, min } from "drizzle-orm";
import type { Db } from "../client";
import { courseGenerationAttempt } from "../schema";
import { newId } from "./ids";
import { countAttemptsSince, reserveRollingQuota } from "./quota";

/**
 * Reserves one attempt in a rolling window before any provider call. Locking the user row
 * serializes reservations across requests and app processes; no lock spans model work.
 * Reservations are retained on failure because those attempts also consume provider quota.
 */
export async function reserveCourseGeneration(db: Db, userId: string, since: Date, limit: number, now: Date): Promise<boolean> {
  return reserveRollingQuota(db, userId, {
    hasRoom: async (tx) => (await countAttemptsSince(tx, courseGenerationAttempt, userId, since)) < limit,
    record: async (tx) => {
      await tx.insert(courseGenerationAttempt).values({ id: newId(), userId, createdAt: now });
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

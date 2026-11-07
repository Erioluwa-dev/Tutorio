import { and, eq, gt, sql } from "drizzle-orm";
import type { Db } from "../client";
import { user, workingPhotoAttempt } from "../schema";
import { newId } from "./ids";

/** A durable allowance, independent of telemetry and retained even when a provider fails. */
export async function reserveWorkingPhoto(db: Db, userId: string, limit: number, now: Date): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [owned] = await tx.select({ id: user.id }).from(user).where(eq(user.id, userId)).for("update");
    if (owned === undefined) return false;
    const since = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    const [count] = await tx.select({ n: sql<number>`count(*)::int` }).from(workingPhotoAttempt)
      .where(and(eq(workingPhotoAttempt.userId, userId), gt(workingPhotoAttempt.createdAt, since)));
    if ((count?.n ?? 0) >= limit) return false;
    await tx.insert(workingPhotoAttempt).values({ id: newId(), userId, createdAt: now });
    return true;
  });
}

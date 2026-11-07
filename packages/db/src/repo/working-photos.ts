import type { Db } from "../client";
import { workingPhotoAttempt } from "../schema";
import { newId } from "./ids";
import { countAttemptsSince, reserveRollingQuota } from "./quota";

/** A durable allowance, independent of telemetry and retained even when a provider fails. */
export async function reserveWorkingPhoto(db: Db, userId: string, limit: number, now: Date): Promise<boolean> {
  const since = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  return reserveRollingQuota(db, userId, {
    hasRoom: async (tx) => (await countAttemptsSince(tx, workingPhotoAttempt, userId, since)) < limit,
    record: async (tx) => {
      await tx.insert(workingPhotoAttempt).values({ id: newId(), userId, createdAt: now });
    },
  });
}

import { and, eq, gt, sql, type AnyColumn } from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";
import type { Db } from "../client";
import { user } from "../schema";

/**
 * Reserves one unit of a per-user rolling-window allowance. Locking the user row serializes reservations across
 * requests and app processes (no lock spans model work); a missing user reserves nothing. `hasRoom` reads the window
 * and `record` writes the reservation, both inside the same transaction. Reservations are kept when the work fails.
 */
export async function reserveRollingQuota(
  db: Db,
  userId: string,
  quota: { hasRoom: (tx: Db) => Promise<boolean>; record: (tx: Db) => Promise<void> },
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [owned] = await tx.select({ id: user.id }).from(user).where(eq(user.id, userId)).for("update");
    if (owned === undefined) return false;
    if (!(await quota.hasRoom(tx))) return false;
    await quota.record(tx);
    return true;
  });
}

/** Rows of an attempts table for one user created after `since`. */
export async function countAttemptsSince(
  db: Db,
  table: PgTable & { userId: AnyColumn; createdAt: AnyColumn },
  userId: string,
  since: Date,
): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(table)
    .where(and(eq(table.userId, userId), gt(table.createdAt, since)));
  return row?.n ?? 0;
}

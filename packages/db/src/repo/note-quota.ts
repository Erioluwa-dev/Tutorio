import { and, eq, gte, inArray, sql } from "drizzle-orm";
import type { Db } from "../client";
import { agentRun, user } from "../schema";
import { noteGenerationAttempt } from "../schema/material-pages";
import { reserveRollingQuota } from "./quota";

/** The union preserves the old rolling limit and counts reservations that have not produced a run yet. */
export async function reserveNoteGeneration(
  db: Db,
  userId: string,
  traceId: string,
  roles: readonly string[],
  limit: number,
  now: Date,
): Promise<number | null> {
  const since = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  let buildOrder: number | null = null;
  await reserveRollingQuota(db, userId, {
    hasRoom: async (tx) => {
      const recentRuns = tx.select({ traceId: agentRun.traceId }).from(agentRun)
        .where(and(eq(agentRun.userId, userId), inArray(agentRun.role, [...roles]), gte(agentRun.createdAt, since)));
      const reserved = tx.select({ traceId: noteGenerationAttempt.traceId }).from(noteGenerationAttempt)
        .where(and(eq(noteGenerationAttempt.userId, userId), gte(noteGenerationAttempt.createdAt, since)));
      const [row] = await tx.select({
        count: sql<number>`(select count(*)::int from (${recentRuns.union(reserved)}) as used_traces)`,
      }).from(user).where(eq(user.id, userId));
      return row !== undefined && row.count < limit;
    },
    record: async (tx) => {
      const [row] = await tx.insert(noteGenerationAttempt)
        .values({ traceId, userId, createdAt: now })
        .returning({ buildOrder: noteGenerationAttempt.buildOrder });
      if (row === undefined) throw new Error("note reservation returned no row");
      buildOrder = row.buildOrder;
    },
  });
  return buildOrder;
}

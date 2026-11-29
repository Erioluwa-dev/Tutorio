import { and, count, countDistinct, desc, eq, gte, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import type { Db } from "../client";
import { agentRun, learningRecommendation } from "../schema";
import { newId } from "./ids";

type NewRecommendation = Omit<typeof learningRecommendation.$inferInsert, "id" | "userId" | "createdAt" | "acceptedAt">;

export async function insertRecommendation(db: Db, userId: string, input: NewRecommendation): Promise<typeof learningRecommendation.$inferSelect> {
  const [row] = await db.insert(learningRecommendation).values({ ...input, id: newId(), userId }).returning();
  if (row === undefined) throw new Error("recommendation insert returned no row");
  return row;
}

export async function listRecommendations(db: Db, userId: string): Promise<(typeof learningRecommendation.$inferSelect)[]> {
  return db
    .select()
    .from(learningRecommendation)
    .where(eq(learningRecommendation.userId, userId))
    .orderBy(desc(learningRecommendation.createdAt));
}

export async function acceptRecommendation(db: Db, userId: string, id: string, now: Date): Promise<boolean> {
  const rows = await db
    .update(learningRecommendation)
    .set({ acceptedAt: now })
    .where(and(eq(learningRecommendation.id, id), eq(learningRecommendation.userId, userId)))
    .returning({ id: learningRecommendation.id });
  return rows.length > 0;
}

type NewAgentRun = Omit<typeof agentRun.$inferInsert, "id" | "createdAt">;

export async function insertAgentRun(db: Db, input: NewAgentRun): Promise<typeof agentRun.$inferSelect> {
  const [row] = await db.insert(agentRun).values({ ...input, id: newId() }).returning();
  if (row === undefined) throw new Error("agent_run insert returned no row");
  return row;
}

/** Removes historical payloads for file-derived rows whose exact references are being scrubbed. */
export async function clearAgentRunOutput(db: Db, inputReferences: string[]): Promise<void> {
  if (inputReferences.length === 0) return;
  await db.update(agentRun).set({ output: null })
    .where(and(inArray(agentRun.inputReference, inputReferences), isNotNull(agentRun.output)));
}

/** The tokens recorded for one piece of work, including unsuccessful provider attempts. */
export async function countAgentTokensForReference(db: Db, inputReference: string): Promise<number> {
  const [row] = await db.select({ tokens: sql<number>`coalesce(sum(coalesce(${agentRun.tokensIn}, 0) + coalesce(${agentRun.tokensOut}, 0)), 0)`.mapWith(Number) })
    .from(agentRun).where(eq(agentRun.inputReference, inputReference));
  return row?.tokens ?? 0;
}

/** Model calls made outside any session (course generation), counted by role and status. */
export async function countGenerationRuns(db: Db): Promise<{ role: string; status: string; count: number }[]> {  const rows = await db
    .select({ role: agentRun.role, status: agentRun.status, count: count() })
    .from(agentRun)
    .where(isNull(agentRun.sessionId))
    .groupBy(agentRun.role, agentRun.status)
    .orderBy(agentRun.role, agentRun.status);
  return rows.map((r) => ({ role: r.role, status: r.status, count: r.count }));
}

/** Distinct model-call traces for one user, role and window; backs the per-day notes budget. */
export async function countUserAgentTraces(db: Db, userId: string, role: string, since: Date): Promise<number> {
  const [row] = await db
    .select({ count: countDistinct(agentRun.traceId) })
    .from(agentRun)
    .where(and(eq(agentRun.userId, userId), eq(agentRun.role, role), gte(agentRun.createdAt, since)));
  return row?.count ?? 0;
}

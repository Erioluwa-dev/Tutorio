import { timingSafeEqual } from "node:crypto";

/** Longest a tick may spend starting jobs; the route's `maxDuration` leaves room for the last job to finish. */
export const TICK_BUDGET_MS = 50_000;
export const TICK_LIMIT = 20;

export interface Ticker {
  tick(opts: { limit: number; budgetMs: number }): Promise<{ ran: number; failed: number; swept: number }>;
}

/** Compares secrets in constant time (a length mismatch is compared against itself so timing does not show it). */
export function secretMatches(given: string | null, expected: string): boolean {
  if (given === null || expected === "") return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  const same = a.length === b.length;
  return timingSafeEqual(same ? a : b, b) && same;
}

/**
 * The cron endpoint's logic. Anything without the right secret, including a deployment with no secret set, gets a plain
 * 404 as if the route did not exist.
 */
export async function handleTick(request: Request, secret: string | undefined, runner: () => Ticker): Promise<Response> {
  if (!secretMatches(request.headers.get("x-jobs-secret"), secret ?? "")) return new Response("Not found", { status: 404 });
  const result = await runner().tick({ limit: TICK_LIMIT, budgetMs: TICK_BUDGET_MS });
  return Response.json(result);
}

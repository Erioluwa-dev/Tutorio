import { canSpend, creditWindows, nextAvailableAt, type CreditEvent, type CreditWindow } from "@tutorio/core";
import { z } from "zod";
import type { LimitedData } from "./limited-actions";
import type { Outcome, SessionLike } from "./learning-actions";

export interface CreditsDeps {
  getSession: () => Promise<SessionLike | null>;
  events: (userId: string, now: Date) => Promise<CreditEvent[]>;
  /** The Limited screen's data for a job kind (`limitedDataFlow`). */
  limitedData: (userId: string, kind: string, now: Date) => Promise<Outcome<LimitedData>>;
  now: () => Date;
}

const querySchema = z.object({
  amount: z.coerce.number().int().min(0).max(1_000_000).default(0),
  kind: z.string().max(100).optional(),
});

const json = (body: unknown, status = 200): Response => Response.json(body, { status, headers: { "cache-control": "no-store" } });

/**
 * Owner-only credit read for the Limited screen (D-39, A-008; the screen is A-011): the three windows, and for
 * `?amount=N` the earliest time N credits fit. `?kind=` adds that job kind's Limited data. The user id is the session's.
 */
export async function creditsFlow(deps: CreditsDeps, url: URL): Promise<Response> {
  const session = await deps.getSession();
  if (session === null) return json({ error: "Sign in to see your credits." }, 401);
  const parsed = querySchema.safeParse({ amount: url.searchParams.get("amount") ?? undefined, kind: url.searchParams.get("kind") ?? undefined });
  if (!parsed.success) return json({ error: "Please try again." }, 400);
  const userId = session.user.id;
  const now = deps.now();
  const events = await deps.events(userId, now);
  const windows: CreditWindow[] = creditWindows(events, now);
  const { amount, kind } = parsed.data;
  const body: Record<string, unknown> = {
    windows,
    amount,
    fits: canSpend(events, now, amount),
    nextAvailableAt: nextAvailableAt(events, now, amount),
  };
  if (kind !== undefined) {
    const limited = await deps.limitedData(userId, kind, now);
    if (!limited.ok) return json({ error: limited.message }, 400);
    body["limited"] = limited.value;
  }
  return json(body);
}

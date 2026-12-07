import { JOB_CREDIT_ESTIMATE, limitedFor } from "@tutorio/learning";
import type { Db } from "@tutorio/db";
import { z } from "zod";
import type { Outcome } from "./learning-actions";

const kindSchema = z.object({ kind: z.string().refine((k) => Object.hasOwn(JOB_CREDIT_ESTIMATE, k)) });

/** What the "Limited" screen shows (10_SCREEN_PLAN): credits missing and when enough free up. No tiers or model names. */
export type LimitedData = { limited: false } | { limited: true; shortfall: number; nextAvailableAt: string | null };

/**
 * Whether the signed-in student could start a job of `kind` now. The user id comes from the session, never the request.
 * `nextAvailableAt` is null only when the job could never fit in a window.
 */
export async function limitedDataFlow(db: Db, userId: string, raw: unknown, now: Date): Promise<Outcome<LimitedData>> {
  const parsed = kindSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, message: "Please try again." };
  const result = await limitedFor(db, userId, parsed.data.kind, now);
  if (result.ok) return { ok: true, value: { limited: false } };
  return { ok: true, value: { limited: true, shortfall: result.shortfall, nextAvailableAt: result.nextAvailableAt?.toISOString() ?? null } };
}

import { listCreditEvents } from "@tutorio/db";
import { headers } from "next/headers";
import { creditsFlow } from "@/lib/credits-route";
import { limitedDataFlow } from "@/lib/limited-actions";
import { getAuth, getDb } from "@/lib/server";

export const dynamic = "force-dynamic";

/** The signed-in student's credit windows and when an amount fits (D-39, A-008). No UI yet; A-011 builds it. */
export async function GET(request: Request): Promise<Response> {
  const db = getDb();
  return creditsFlow(
    {
      getSession: async () => getAuth().api.getSession({ headers: await headers() }),
      events: (userId, now) => listCreditEvents(db, userId, now),
      limitedData: (userId, kind, now) => limitedDataFlow(db, userId, { kind }, now),
      now: () => new Date(),
    },
    new URL(request.url),
  );
}

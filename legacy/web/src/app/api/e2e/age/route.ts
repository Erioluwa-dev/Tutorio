import { headers } from "next/headers";
import { NextResponse } from "next/server";
import { sql } from "drizzle-orm";
import { isE2E } from "@/lib/e2e-mode";
import { getAuth, getDb } from "@/lib/server";

export const dynamic = "force-dynamic";

const MAX_DAYS = 60;

/**
 * Run-through only: makes the signed-in student's history `days` older, which is how the walkthrough lets a week
 * pass before a review. It exists only in the in-process run-through mode (no DATABASE_URL, TUTORIO_E2E_FAKE=1);
 * anywhere else the route does not exist.
 */
export async function POST(request: Request): Promise<Response> {
  if (!isE2E()) return new NextResponse(null, { status: 404 });
  const session = await getAuth().api.getSession({ headers: await headers() });
  if (!session) return new NextResponse(null, { status: 401 });
  const body = (await request.json().catch(() => ({}))) as { days?: unknown };
  const days = typeof body.days === "number" && Number.isInteger(body.days) && body.days > 0 && body.days <= MAX_DAYS ? body.days : null;
  if (days === null) return NextResponse.json({ error: "days must be a whole number from 1 to 60" }, { status: 400 });
  const db = getDb();
  const id = session.user.id;
  const back = sql.raw(`interval '${String(days)} days'`);
  await db.execute(sql`update attempt set created_at = created_at - ${back} where user_id = ${id}`);
  await db.execute(sql`update mastery_event set created_at = created_at - ${back} where user_id = ${id}`);
  await db.execute(sql`update mastery_record set next_review_at = next_review_at - ${back}, last_evaluated_at = last_evaluated_at - ${back} where user_id = ${id}`);
  await db.execute(sql`update learning_session set started_at = started_at - ${back} where user_id = ${id}`);
  return NextResponse.json({ aged: days });
}

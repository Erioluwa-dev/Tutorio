import { describe, expect, test } from "bun:test";
import { recordCreditEvent, user, type Db } from "@tutorio/db";
import { createTestDb } from "@tutorio/db/testing";
import { listCreditEvents } from "@tutorio/db";
import { JOB_CREDIT_ESTIMATE } from "@tutorio/learning";
import { creditsFlow, type CreditsDeps } from "./credits-route";
import { limitedDataFlow } from "./limited-actions";

const NOW = new Date("2026-03-10T12:00:00Z");
const KIND = Object.keys(JOB_CREDIT_ESTIMATE)[0] ?? "";

async function setup(session: string | null): Promise<{ db: Db; deps: CreditsDeps; reads: string[] }> {
  const db = await createTestDb();
  await db.insert(user).values([
    { id: "alice", name: "Alice", email: "alice@example.com" },
    { id: "bob", name: "Bob", email: "bob@example.com" },
  ]);
  const reads: string[] = [];
  const deps: CreditsDeps = {
    getSession: () => Promise.resolve(session === null ? null : { user: { id: session } }),
    events: (userId, now) => {
      reads.push(userId);
      return listCreditEvents(db, userId, now);
    },
    limitedData: (userId, kind, now) => limitedDataFlow(db, userId, { kind }, now),
    now: () => NOW,
  };
  return { db, deps, reads };
}

const get = (deps: CreditsDeps, query: string) => creditsFlow(deps, new URL(`http://x/api/credits${query}`));

describe("GET /api/credits (A-008)", () => {
  test("no session: 401, and nothing is read", async () => {
    const { deps, reads } = await setup(null);
    expect((await get(deps, "?amount=10")).status).toBe(401);
    expect(reads).toEqual([]);
  });

  test("gives the three windows and when the amount fits, for the session's user only", async () => {
    const { db, deps, reads } = await setup("alice");
    const at = new Date(NOW.getTime() - 3_600_000);
    await recordCreditEvent(db, "alice", { kind: "hold", credits: 600 }, at);
    await recordCreditEvent(db, "bob", { kind: "hold", credits: 5 }, at);
    const res = await get(deps, `?amount=40&userId=bob&kind=${KIND}`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { windows: { name: string; used: number }[]; fits: boolean; nextAvailableAt: string; limited: { limited: boolean } };
    expect(body.windows).toHaveLength(3);
    expect(body.windows.every((w) => w.used === 600)).toBe(true);
    expect(body.fits).toBe(false);
    expect(body.nextAvailableAt).toBe(new Date(at.getTime() + 5 * 3_600_000).toISOString());
    expect(body.limited.limited).toBe(true);
    expect(reads).toEqual(["alice"]);
  });

  test("a bad amount or kind is a 400", async () => {
    const { deps } = await setup("alice");
    expect((await get(deps, "?amount=-1")).status).toBe(400);
    expect((await get(deps, "?amount=1&kind=constructor")).status).toBe(400);
  });
});

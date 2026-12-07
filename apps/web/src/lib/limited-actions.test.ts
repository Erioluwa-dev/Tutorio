import { describe, expect, test } from "bun:test";
import { recordCreditEvent, user, type Db } from "@tutorio/db";
import { createTestDb } from "@tutorio/db/testing";
import { JOB_CREDIT_ESTIMATE } from "@tutorio/learning";
import { limitedDataFlow } from "./limited-actions";

const NOW = new Date("2026-03-10T12:00:00Z");
const KIND = Object.keys(JOB_CREDIT_ESTIMATE)[0] ?? "";
const ESTIMATE = JOB_CREDIT_ESTIMATE[KIND] ?? 0;

async function setup(): Promise<Db> {
  const db = await createTestDb();
  await db.insert(user).values({ id: "alice", name: "Alice", email: "alice@example.com" });
  return db;
}

describe("Limited screen data (A-008)", () => {
  test("says nothing is limiting when the job fits", async () => {
    expect(await limitedDataFlow(await setup(), "alice", { kind: KIND }, NOW)).toEqual({ ok: true, value: { limited: false } });
  });

  test("gives the shortfall and the time credits free up when the 5-hour window is full", async () => {
    const db = await setup();
    const at = new Date(NOW.getTime() - 3_600_000);
    await recordCreditEvent(db, "alice", { kind: "hold", credits: 600 }, at);
    const out = await limitedDataFlow(db, "alice", { kind: KIND }, NOW);
    expect(out).toEqual({ ok: true, value: { limited: true, shortfall: ESTIMATE, nextAvailableAt: new Date(at.getTime() + 5 * 3_600_000).toISOString() } });
  });

  test("rejects a kind that is not metered", async () => {
    expect(await limitedDataFlow(await setup(), "alice", { kind: "constructor" }, NOW)).toEqual({ ok: false, message: "Please try again." });
  });
});

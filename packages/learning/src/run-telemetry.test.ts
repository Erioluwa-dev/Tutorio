import { describe, expect, test } from "bun:test";
import type { RunRecord } from "@tutorio/ai";
import type { Db } from "@tutorio/db";
import { recordRuns, type TelemetryFailure } from "./run-telemetry";

const record = (role: string): RunRecord => ({
  traceId: "t1",
  role,
  tier: "fast",
  provider: "p",
  model: "m",
  status: "succeeded",
  latencyMs: 1,
  tokensIn: 1,
  tokensOut: 1,
  costEstimate: 0,
});

// Every insert fails, as it would while the database is unreachable.
const brokenDb = {
  insert: () => {
    throw new TypeError("connection refused at postgres://secret@host");
  },
} as unknown as Db;

describe("recordRuns", () => {
  test("a failed insert never breaks the request and is reported with ids and the error name only", async () => {
    const seen: TelemetryFailure[] = [];
    await recordRuns(brokenDb, { sessionId: "s1", userId: "u1", traceId: "t1" }, [record("teacher.hint"), record("evaluator")], null, (f) => {
      seen.push(f);
    });
    expect(seen).toEqual([
      { role: "teacher.hint", traceId: "t1", error: "TypeError" },
      { role: "evaluator", traceId: "t1", error: "TypeError" },
    ]);
    expect(JSON.stringify(seen)).not.toContain("secret");
  });

  test("a reporter that throws, or no reporter at all, still leaves the request alone", async () => {
    const owner = { sessionId: null, userId: "u1", traceId: "t1" };
    await recordRuns(brokenDb, owner, [record("tutor.socratic")]);
    await recordRuns(brokenDb, owner, [record("tutor.socratic")], null, () => {
      throw new Error("logger down");
    });
  });
});

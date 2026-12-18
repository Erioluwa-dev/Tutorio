import { describe, expect, test } from "bun:test";
import { ROLE_LIMITS, type CallInput, type CallResult } from "@tutorio/ai";
import type { Db } from "@tutorio/db";
import { createTestDb } from "@tutorio/db/testing";
import { z } from "zod";
import { runAgent, type Env, type Scope } from "./env";
import { ALL_RUNTIME_ROLES } from "./prompt-check/cases";
import { NOTES_PLANNER_ROLE, NOTES_WRITER_ROLE } from "./notes/pipeline";
import { NOTES_EDITOR_ROLE } from "./tier-routing";
import { PAST_EXPLAIN_ROLE, PAPER_EXTRACT_ROLE } from "./past-papers/agents";
import { TIMETABLE_EXTRACT_ROLE } from "./semester/handler";
import { FLASHCARD_ROLE } from "./flashcards";
import { STUDY_PACK_QUIZ_ROLE } from "./study-pack";
import type { LlmGateway } from "./types";

const Reply = z.object({ confidence: z.number() });

/** A gateway that records what the learning layer hands it and answers like a gateway that honours `budgetTokens`. */
function recordingGateway() {
  const seen: { budgetTokens: number | undefined }[] = [];
  const gateway: LlmGateway = {
    call: <T extends z.ZodType>(input: CallInput<T>): Promise<CallResult<z.output<T>>> => {
      seen.push({ budgetTokens: input.budgetTokens });
      if (input.budgetTokens !== undefined && input.budgetTokens < 200) {
        return Promise.resolve({ ok: false, error: { code: "over_budget", message: "no room" }, runs: [] });
      }
      const output = input.schema.parse({ confidence: 1 });
      const run = { traceId: input.traceId, role: input.role, tier: input.tier, provider: "fake", model: "m", status: "succeeded" as const, latencyMs: 1, tokensIn: 900, tokensOut: 100, costEstimate: 0 };
      return Promise.resolve({ ok: true, output, run });
    },
  };
  return { gateway, seen };
}

async function harness(maxTokens: number) {
  const db: Db = await createTestDb();
  const rec = recordingGateway();
  const env: Env = {
    db,
    gateway: rec.gateway,
    now: () => new Date("2026-01-01T00:00:00Z"),
    newId: () => "trace",
    maxLlmCalls: 100,
    runs: undefined,
    defaultSlug: undefined,
    curriculum: () => Promise.resolve(null),
    forgetCurriculum: () => undefined,
    codeRunner: null,
    onGenerationStats: undefined,
  };
  const scope: Scope = { userId: "u", sessionId: null, budgetExceeded: false, spend: { tokens: 0, calls: 0, maxTokens, maxCalls: 50 } };
  const call = () => runAgent(env, scope, { tier: "standard", role: "examiner", system: "s", user: "u", schema: Reply, inputReference: "t:1" });
  return { scope, seen: rec.seen, call };
}

describe("job token budget reaches every call (A-006)", () => {
  test("each call is given exactly what is left, so the last one cannot overshoot", async () => {
    const h = await harness(2_500);
    await h.call(); // uses 1,000
    await h.call(); // uses 1,000
    await h.call(); // 500 left: the gateway is told so and caps the reply to fit
    expect(h.seen.map((s) => s.budgetTokens)).toEqual([2_500, 1_500, 500]);
    // the budget is now spent (3,000 of 2,500), so no further call is made
    expect(await h.call()).toBeNull();
    expect(h.seen).toHaveLength(3);
  });

  test("a gateway refusal for lack of budget raises the budget flag", async () => {
    const h = await harness(150);
    expect(await h.call()).toBeNull();
    expect(h.scope.budgetExceeded).toBe(true);
  });

  test("no spend means no budget is passed", async () => {
    const h = await harness(1_000);
    delete h.scope.spend;
    await h.call();
    expect(h.seen[0]?.budgetTokens).toBeUndefined();
  });
});

describe("the role table", () => {
  test("has a row for every runtime role, with a positive ceiling and input limit", () => {
    const extras = ["module.linker", PAST_EXPLAIN_ROLE, PAPER_EXTRACT_ROLE, TIMETABLE_EXTRACT_ROLE, FLASHCARD_ROLE, STUDY_PACK_QUIZ_ROLE, "audit.verifier", "teaching.rubric_judge", "tutor.sycophancy_judge", NOTES_PLANNER_ROLE, NOTES_WRITER_ROLE, NOTES_EDITOR_ROLE];
    for (const role of [...ALL_RUNTIME_ROLES, ...extras]) {
      const row = ROLE_LIMITS[role];
      expect(row, role).toBeDefined();
      expect(row?.maxOutputTokens, role).toBeGreaterThan(0);
      expect(row?.maxInputTokens, role).toBeGreaterThan(0);
    }
  });
});

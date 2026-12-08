import { describe, expect, test } from "bun:test";
import { createDefaultProviders, createGateway, defaultConfig } from "@tutorio/ai";
import { user } from "@tutorio/db";
import { createTestDb } from "@tutorio/db/testing";
import { z } from "zod";
import type { Scope } from "../env";
import { callPaperModel } from "./model";
import { paperEnv } from "./env";

describe("callPaperModel budget (A-006)", () => {
  test("a nearly spent budget refuses before any provider call and flags the scope", async () => {
    const db = await createTestDb();
    await db.insert(user).values({ id: "alice", name: "alice", email: "alice@example.com" });
    let fetched = 0;
    const gateway = createGateway({
      config: defaultConfig,
      providers: createDefaultProviders({ OPENROUTER_API_KEY: "k", GEMINI_API_KEY: "k", CLEANAPIS_API_KEY: "k" }),
      fetch: () => {
        fetched += 1;
        return Promise.reject(new Error("a provider must not be called"));
      },
    });
    const env = paperEnv({ db, gateway, now: () => new Date("2026-03-01T12:00:00Z"), jobs: { enqueue: () => Promise.resolve({ id: "j", created: true }) } });
    // 5 tokens left: below any useful reply, but the pre-check (tokens < maxTokens) still lets the call through.
    const scope: Scope = { userId: "alice", sessionId: null, budgetExceeded: false, spend: { tokens: 199_995, calls: 0, maxTokens: 200_000, maxCalls: 8 } };
    const out = await callPaperModel(env, scope, {
      tier: "fast",
      role: "past_paper.extract",
      system: "s",
      user: "u",
      schema: z.object({ a: z.string() }),
      inputReference: "paper:1",
    });
    expect(out).toBeNull();
    expect(fetched).toBe(0);
    expect(scope.budgetExceeded).toBe(true);
  });
});

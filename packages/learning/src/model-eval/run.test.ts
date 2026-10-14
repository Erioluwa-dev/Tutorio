import { describe, expect, test } from "bun:test";
import type { Provider, ProviderResult } from "@tutorio/ai";
import { gradeProbes, hardGradeProbes, plannerRequests, type GradeProbe } from "./probes";
import {
  MAX_HONOURED_WAIT_MS,
  RATE_LIMIT_RETRIES,
  isRateLimited,
  probeModel,
  rateLimitDelayMs,
  summarizeRole,
} from "./run";

const SEED = 11;
const R429: ProviderResult = { ok: false, kind: "http_429", status: 429 };
const R429_WAIT: ProviderResult = { ok: false, kind: "http_429", status: 429, retryAfterMs: 3_600_000 };

const contract = (result: unknown): string =>
  JSON.stringify({ result, evidence: [], confidence: 1, identified_uncertainties: [], recommended_next_action: null });

const okResult = (content: string): ProviderResult => ({ ok: true, content, tokensIn: 10, tokensOut: 5 });

function scriptedProvider(script: ProviderResult[]): Provider & { calls: number } {
  const p = {
    name: "gemini",
    available: true,
    calls: 0,
    complete: (): Promise<ProviderResult> => {
      p.calls += 1;
      const next = script[p.calls - 1];
      if (next === undefined) throw new Error(`script exhausted after ${String(p.calls)} calls`);
      return Promise.resolve(next);
    },
  };
  return p;
}

const instant = (sleeps: number[]) => (ms: number): Promise<void> => {
  sleeps.push(ms);
  return Promise.resolve();
};

describe("rate-limit backoff", () => {
  test("falls back to 2/4/8s plus jitter and honours a capped Retry-After", () => {
    const zero = () => 0;
    expect(rateLimitDelayMs(0, undefined, zero)).toBe(2000);
    expect(rateLimitDelayMs(1, undefined, zero)).toBe(4000);
    expect(rateLimitDelayMs(2, undefined, zero)).toBe(8000);
    expect(rateLimitDelayMs(0, undefined, () => 0.999)).toBe(2999);
    expect(rateLimitDelayMs(0, 5000, zero)).toBe(5000);
    expect(rateLimitDelayMs(0, 3_600_000, zero)).toBe(MAX_HONOURED_WAIT_MS);
  });

  test("detects rate limits by status code in the error", () => {
    expect(isRateLimited("http_429:429")).toBe(true);
    expect(isRateLimited("timeout")).toBe(false);
    expect(isRateLimited(undefined)).toBe(false);
  });
});

describe("rate-limit retry and abort", () => {
  test("a persistent 429 exhausts retries, then stops the run as having no result", async () => {
    const sleeps: number[] = [];
    const p = scriptedProvider(Array.from({ length: 50 }, () => R429));
    const res = await probeModel({ provider: "gemini", model: "m" }, [p], { seed: SEED, scale: "quick", pauseMs: 0, sleep: instant(sleeps), rand: () => 0 });
    expect(p.calls).toBe(1 + RATE_LIMIT_RETRIES);
    expect(sleeps).toEqual([2000, 4000, 8000]);
    expect(res.solver.notes["aborted_on_quota"]).toBe(1);
    expect(res.hint.n).toBe(0);
    expect(res.evaluator.n).toBe(0);
    expect(summarizeRole(res.solver).inconclusive).toBe(true);
  });

  test("a huge Retry-After aborts without waiting it out", async () => {
    const sleeps: number[] = [];
    const p = scriptedProvider(Array.from({ length: 50 }, () => R429_WAIT));
    const res = await probeModel({ provider: "gemini", model: "m" }, [p], { seed: SEED, scale: "quick", pauseMs: 0, sleep: instant(sleeps), rand: () => 0 });
    expect(p.calls).toBe(1);
    expect(sleeps).toEqual([]);
    expect(res.solver.notes["aborted_on_quota"]).toBe(1);
  });

  test("two 429s then success keeps every attempt in the stats and continues the run", async () => {
    const script: ProviderResult[] = [
      R429,
      R429,
      okResult(contract({ answers: [] })),
      okResult(contract({ hint: "trace one call at a time" })),
      okResult(contract({ hint: "trace one call at a time" })),
      okResult(contract({ hint: "trace one call at a time" })),
    ];
    const scriptGrading = (probes: GradeProbe[], analysed: (p: GradeProbe) => boolean): void => {
      for (const probe of probes) {
        script.push(okResult(contract({ judgeable: false, criteria: [], mistakes_present: [], reasoning_quality: "r", what_was_right: "r", what_was_wrong: "w" })));
        if (!probe.hostile && analysed(probe)) {
          script.push(okResult(contract({ error_type: "unknown", misconception_type_id: null, explanation: "e", next_correction: "n" })));
        }
      }
    };
    scriptGrading(gradeProbes(SEED, 1), (p) => p.misconception !== null || p.id.endsWith("-slip"));
    scriptGrading(hardGradeProbes(SEED, 1), (p) => p.misconception !== null);
    const concepts = [
      { key: "a", name: "A", description: "d", prerequisite_keys: [], difficulty: 1, misconceptions: [] },
      { key: "b", name: "B", description: "d", prerequisite_keys: ["a"], difficulty: 2, misconceptions: [] },
    ];
    for (const _req of plannerRequests(8)) {
      script.push(okResult(contract({ domain: "programming", refusal: "", canonical_topic: "t", title: "t", concepts })));
    }
    const sleeps: number[] = [];
    const p = scriptedProvider(script);
    const res = await probeModel({ provider: "gemini", model: "m" }, [p], { seed: SEED, scale: "quick", pauseMs: 0, sleep: instant(sleeps), rand: () => 0 });
    expect(p.calls).toBe(script.length);
    expect(sleeps).toEqual([2000, 4000]);
    expect(res.solver.calls).toHaveLength(3);
    expect(res.solver.calls.filter((c) => !c.ok && isRateLimited(c.error))).toHaveLength(2);
    expect(res.solver.calls.at(-1)?.ok).toBe(true);
    expect(Object.values(res).every((r) => r.notes["aborted_on_quota"] === undefined)).toBe(true);
    expect(res.hint.n).toBe(3);
    expect(res.solver.n).toBe(8);
    expect(res.solver.passed).toBe(0);
    expect(summarizeRole(res.solver).inconclusive).toBe(true);
    expect(summarizeRole(res.hint).inconclusive).toBe(false);
  });
});

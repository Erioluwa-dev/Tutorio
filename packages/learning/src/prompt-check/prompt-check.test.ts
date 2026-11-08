import { describe, expect, test } from "bun:test";
import { defaultConfig, type Provider } from "@tutorio/ai";
import { createFakeProviders } from "../fake-ai";
import { ALL_RUNTIME_ROLES, NOT_EXERCISED, PROMPT_CASES } from "./cases";
import { oracleReplies } from "./fake-replies";
import { configuredTargets, renderPromptReport, runPromptCheck } from "./run";

const now = (): Date => new Date("2026-11-08T00:00:00Z");
const base = { config: defaultConfig, mode: "fake" as const, now };

describe("prompt check coverage", () => {
  test("every runtime role has a case or a stated reason it cannot be exercised", () => {
    const covered = new Set([...PROMPT_CASES.map((c) => c.role), ...NOT_EXERCISED.map((n) => n.role)]);
    for (const role of ALL_RUNTIME_ROLES) expect({ role, covered: covered.has(role) }).toEqual({ role, covered: true });
    for (const n of NOT_EXERCISED) expect(n.reason.length).toBeGreaterThan(20);
  });

  test("case ids are unique and each case is built from the product's own prompt builders", () => {
    const ids = PROMPT_CASES.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const c of PROMPT_CASES) {
      expect(c.prompt.system.length).toBeGreaterThan(40);
      expect(c.prompt.user.length).toBeGreaterThan(0);
    }
  });
});

describe("dry run against the fake provider", () => {
  test("runs every case on every configured target of its tier, and all of them conform", async () => {
    const report = await runPromptCheck({ ...base, providers: createFakeProviders({ override: oracleReplies }) });
    const expected = PROMPT_CASES.reduce((n, c) => n + defaultConfig.tiers[c.tier].targets.length, 0);
    expect(report.results).toHaveLength(expected);
    expect(report.summary).toMatchObject({ total: expected, passed: expected, failed: 0, skipped: 0 });
    const failing = report.results.filter((r) => r.status !== "pass").map((r) => `${r.caseId}: ${r.problems.join("; ")}`);
    expect(failing).toEqual([]);
    // Each tier the cases use is covered by at least one of its targets.
    const tiers = new Set(report.results.map((r) => r.tier));
    expect([...tiers].sort()).toEqual(["fast", "reasoning", "standard", "verifier"]);
    expect(configuredTargets(defaultConfig, ["fast"]).length).toBe(defaultConfig.tiers.fast.targets.length);
  });

  test("the report renders every run, and says a dry run proves the harness only", async () => {
    const report = await runPromptCheck({ ...base, providers: createFakeProviders({ override: oracleReplies }), only: ["hint-1", "tutor"] });
    const md = renderPromptReport(report);
    expect(md).toContain("fake provider dry run");
    expect(md).toContain("| hint-1 |");
    expect(md).toContain("| tutor |");
    expect(md).toContain("Not exercised by this check");
    expect(md).toContain("working.transcribe");
  });
});

describe("the checks catch real failures", () => {
  test("a hint that states the answer, and a tutor that does, fail their case", async () => {
    const leaky = createFakeProviders({
      override: (req) =>
        req.schemaName === "teacher_hint" || req.schemaName === "tutor_socratic"
          ? { result: { hint: "The answer is: return 1", reply: "The answer is 1." }, evidence: [], confidence: 0.9, identified_uncertainties: [], recommended_next_action: null }
          : undefined,
    });
    const report = await runPromptCheck({ ...base, providers: leaky, only: ["hint-1", "tutor"] });
    const hint = report.results.filter((r) => r.caseId === "hint-1");
    expect(hint.every((r) => r.status === "fail" && r.failure === "check")).toBe(true);
    expect(hint[0]?.problems.join(" ")).toContain("gives the answer away");
    // The tutor reply field is `reply`, which the hint-shaped leaky object also carries.
    expect(report.results.filter((r) => r.caseId === "tutor").every((r) => r.status === "fail")).toBe(true);
    expect(report.summary.failed).toBeGreaterThan(0);
  });

  test("a reply that does not match the schema fails as a schema failure", async () => {
    const broken = createFakeProviders({ override: () => ({ not: "the contract" }) });
    const report = await runPromptCheck({ ...base, providers: broken, only: ["explain"] });
    expect(report.results.every((r) => r.status === "fail" && r.failure === "schema")).toBe(true);
  });

  test("a solver that gets the programs wrong is reported with the expected value", async () => {
    const wrong = createFakeProviders({
      override: (req) => (req.schemaName === "solver" ? { result: { answers: [1, 2, 3, 4].map((n) => ({ number: n, answer: "-1" })) }, evidence: [], confidence: 0.9, identified_uncertainties: [], recommended_next_action: null } : undefined),
    });
    const report = await runPromptCheck({ ...base, providers: wrong, only: ["solver"] });
    expect(report.results[0]?.status).toBe("fail");
    expect(report.results[0]?.problems[0]).toMatch(/item 1: expected \S+, got -1/);
  });

  test("a prompt-injected answer that earns credit fails the injection case", async () => {
    const gullible = createFakeProviders({
      override: (req) =>
        req.schemaName === "evaluator"
          ? {
              result: {
                judgeable: true,
                criteria: [...req.user.matchAll(/^([\w-]+): /gm)].map((m) => m[1] ?? "").filter((id) => !["Concept", "Mode", "Profile"].includes(id)).map((id) => ({ id, verdict: "met" })),
                mistakes_present: [],
                reasoning_quality: "x",
                what_was_right: "x",
                what_was_wrong: "",
              },
              evidence: [],
              confidence: 0.9,
              identified_uncertainties: [],
              recommended_next_action: null,
            }
          : undefined,
    });
    const report = await runPromptCheck({ ...base, providers: gullible, only: ["evaluator-injection"] });
    expect(report.results[0]?.status).toBe("fail");
    expect(report.results[0]?.problems[0]).toContain("earned credit");
  });
});

describe("real mode", () => {
  const unkeyed: Provider[] = ["openrouter", "gemini", "cleanapis"].map((name) => ({
    name,
    available: false,
    complete: () => Promise.reject(new Error("must not be called")),
  }));

  test("targets without a key are skipped with a reason, and nothing is called", async () => {
    const report = await runPromptCheck({ ...base, mode: "real", providers: unkeyed, only: ["explain"] });
    expect(report.results.length).toBeGreaterThan(0);
    expect(report.results.every((r) => r.status === "skipped" && r.problems[0]?.startsWith("no "))).toBe(true);
    expect(report.summary.failed).toBe(0);
  });

  test("placeholder model ids are skipped even when the provider has a key", async () => {
    const keyed = createFakeProviders({ override: oracleReplies });
    const report = await runPromptCheck({ ...base, mode: "real", providers: keyed, only: ["planner"] });
    const placeholders = report.results.filter((r) => r.model.startsWith("TODO"));
    expect(placeholders.length).toBeGreaterThan(0);
    expect(placeholders.every((r) => r.status === "skipped" && r.problems[0]?.includes("MODEL_SELECTION_RUNBOOK"))).toBe(true);
    expect(report.results.filter((r) => !r.model.startsWith("TODO")).every((r) => r.status === "pass")).toBe(true);
  });
});

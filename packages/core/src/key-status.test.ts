import { describe, expect, test } from "bun:test";
import {
  answersAgree,
  canonicalKey,
  keyClassFor,
  keyCountsForMastery,
  legacyKeyClass,
  OPEN_KEYS_COUNT_FOR_MASTERY,
  practiceUse,
  resolveKey,
  toRubric,
  type KeyClass,
  type KeyEvidence,
  type KeyResolution,
  type KeyStatus,
  type KeyValue,
  type MarkingScheme,
} from "./key-status";
import { rubricProblems, RubricSchema } from "./rubric";

let seq = 0;
const at = (minute: number): string => new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString();
const ans = (answer: string): KeyValue => ({ kind: "answer", answer });
const SCHEME: MarkingScheme = { points: [{ id: "p2", description: "names chlorophyll", marks: 1 }, { id: "p1", description: "light energy", marks: 1 }], partial_min: 1 };
const OTHER_SCHEME: MarkingScheme = { points: [{ id: "p1", description: "mentions water", marks: 2 }], partial_min: 1 };
const marking = (scheme: MarkingScheme): KeyValue => ({ kind: "marking", scheme });

function ev(source: KeyEvidence["source"], verdict: KeyEvidence["verdict"], opts: Partial<KeyEvidence> & { minute?: number } = {}): KeyEvidence {
  seq += 1;
  return {
    id: opts.id ?? `e${String(seq)}`,
    source,
    verdict,
    value: opts.value ?? null,
    target_key: opts.target_key ?? null,
    provider: opts.provider ?? null,
    model: opts.model ?? null,
    actor_role: opts.actor_role ?? null,
    created_at: at(opts.minute ?? seq),
  };
}
const ms = (a: string | KeyValue, minute?: number): KeyEvidence => ev("mark_scheme", "proposes", { value: typeof a === "string" ? ans(a) : a, ...(minute !== undefined && { minute }) });
const tool = (a: string, provider = "openrouter"): KeyEvidence => ev("tool", "proposes", { value: ans(a), provider });
const solve = (a: string, provider: string | null): KeyEvidence => ev("solve", "proposes", { value: ans(a), provider });
const unsureSolve = (provider: string): KeyEvidence => ev("solve", "unsure", { provider });
const review = (v: KeyValue, verdict: "approves" | "rejects" | "unsure", minute?: number): KeyEvidence =>
  ev("ai_review", verdict, { target_key: canonicalKey(v), provider: "gemini", ...(minute !== undefined && { minute }) });
const human = (verdict: "verify" | "dispute", role: "admin" | "teacher", minute: number, value: KeyValue | null = null): KeyEvidence =>
  ev("human", verdict, { actor_role: role, minute, value });

const sameAnswer = (a: string, b: string): boolean => answersAgree({ answer_type: "exact_value" }, a, b);

function resolve(keyClass: KeyClass, evidence: KeyEvidence[], opts: { legacy?: boolean; reports?: number[] } = {}): KeyResolution {
  return resolveKey({
    keyClass,
    legacy: opts.legacy ?? false,
    evidence,
    openWrongAnswerReports: (opts.reports ?? []).map((m, i) => ({ id: `r${String(i)}`, created_at: at(m) })),
    sameAnswer,
  });
}

interface Row {
  name: string;
  keyClass: KeyClass;
  evidence: () => KeyEvidence[];
  legacy?: boolean;
  reports?: number[];
  status: KeyStatus | null;
  rule: KeyResolution["rule"];
  key?: KeyValue | null;
}

const rows: Row[] = [
  // ---- human and report precedence ----
  { name: "teacher verify", keyClass: "closed", evidence: () => [human("verify", "teacher", 10, ans("4"))], status: "verified", rule: "human.verify", key: ans("4") },
  { name: "teacher dispute", keyClass: "closed", evidence: () => [human("dispute", "teacher", 10)], status: "disputed", rule: "human.dispute", key: null },
  { name: "admin verify then teacher dispute: admin wins", keyClass: "closed", evidence: () => [human("verify", "admin", 10, ans("4")), human("dispute", "teacher", 20)], status: "verified", rule: "human.verify" },
  { name: "teacher verify then admin dispute: admin wins", keyClass: "closed", evidence: () => [human("verify", "teacher", 10, ans("4")), human("dispute", "admin", 20)], status: "disputed", rule: "human.dispute" },
  { name: "teacher dispute then admin verify: admin wins", keyClass: "closed", evidence: () => [human("dispute", "teacher", 10), human("verify", "admin", 5, ans("4"))], status: "verified", rule: "human.verify" },
  { name: "latest of two teacher decisions", keyClass: "closed", evidence: () => [human("verify", "teacher", 10, ans("4")), human("dispute", "teacher", 20)], status: "disputed", rule: "human.dispute" },
  { name: "latest of two admin decisions", keyClass: "closed", evidence: () => [human("dispute", "admin", 30), human("verify", "admin", 20, ans("4"))], status: "disputed", rule: "human.dispute" },
  { name: "human beats agreeing machine evidence", keyClass: "computable", evidence: () => [tool("4"), solve("4", "gemini"), human("dispute", "teacher", 99)], status: "disputed", rule: "human.dispute" },
  { name: "report opened before a human verify is overridden by it", keyClass: "closed", evidence: () => [human("verify", "teacher", 10, ans("4"))], reports: [5], status: "verified", rule: "human.verify" },
  { name: "report opened after a human verify disputes again", keyClass: "closed", evidence: () => [human("verify", "admin", 10, ans("4"))], reports: [20], status: "disputed", rule: "report.open", key: null },
  { name: "report disputes verified machine evidence", keyClass: "computable", evidence: () => [tool("4"), solve("4", "gemini")], reports: [1], status: "disputed", rule: "report.open" },
  { name: "report disputes a legacy question", keyClass: "closed", legacy: true, evidence: () => [], reports: [1], status: "disputed", rule: "report.open" },
  { name: "legacy untouched by machine evidence", keyClass: "closed", legacy: true, evidence: () => [ms("5"), solve("5", "a")], status: null, rule: "legacy", key: null },
  { name: "legacy with no evidence", keyClass: "open", legacy: true, evidence: () => [], status: null, rule: "legacy" },
  { name: "legacy human verify", keyClass: "closed", legacy: true, evidence: () => [human("verify", "admin", 3, ans("7"))], status: "verified", rule: "human.verify", key: ans("7") },
  { name: "legacy human verify with no value keeps the authored key", keyClass: "closed", legacy: true, evidence: () => [human("verify", "admin", 3)], status: "verified", rule: "human.verify", key: null },
  // ---- mark schemes disagree ----
  { name: "two mark schemes disagree", keyClass: "closed", evidence: () => [ms("4"), ms("5"), solve("4", "a")], status: "disputed", rule: "mark_schemes.disagree" },
  { name: "two equivalent mark schemes are fine", keyClass: "closed", evidence: () => [ms("4"), ms("4.0"), solve("4", "a")], status: "verified", rule: "closed.mark_scheme" },
  // ---- computable ----
  { name: "computable: tools disagree", keyClass: "computable", evidence: () => [tool("4"), tool("5")], status: "disputed", rule: "computable.conflict" },
  { name: "computable: tool and mark scheme agree", keyClass: "computable", evidence: () => [tool("4"), ms("4")], status: "verified", rule: "computable.tool_mark_scheme", key: ans("4") },
  { name: "computable: tool and mark scheme disagree", keyClass: "computable", evidence: () => [tool("4"), ms("5"), solve("4", "gemini")], status: "disputed", rule: "computable.conflict" },
  { name: "computable: tool and solve on another provider agree", keyClass: "computable", evidence: () => [tool("4", "openrouter"), solve("4.0", "gemini")], status: "verified", rule: "computable.tool_agreed", key: ans("4") },
  { name: "computable: solve from the tool's own provider does not verify", keyClass: "computable", evidence: () => [tool("4", "gemini"), solve("4", "gemini")], status: "proposed", rule: "proposed.single_source", key: ans("4") },
  { name: "computable: solve with unknown provider does not verify", keyClass: "computable", evidence: () => [tool("4", "gemini"), solve("4", null)], status: "proposed", rule: "proposed.single_source" },
  { name: "computable: only disagreeing solves", keyClass: "computable", evidence: () => [tool("4"), solve("5", "gemini")], status: "disputed", rule: "computable.conflict" },
  { name: "computable: unsure solve ignored", keyClass: "computable", evidence: () => [tool("4"), unsureSolve("gemini")], status: "proposed", rule: "proposed.single_source" },
  { name: "computable: tool alone", keyClass: "computable", evidence: () => [tool("4")], status: "proposed", rule: "proposed.single_source", key: ans("4") },
  { name: "computable: mark scheme without tool stays proposed", keyClass: "computable", evidence: () => [ms("4"), solve("4", "gemini")], status: "proposed", rule: "proposed.single_source", key: ans("4") },
  { name: "computable: two agreeing solves without tool stay proposed", keyClass: "computable", evidence: () => [solve("4", "a"), solve("4", "b")], status: "proposed", rule: "proposed.single_source", key: ans("4") },
  { name: "computable: nothing", keyClass: "computable", evidence: () => [], status: "unkeyed", rule: "unkeyed.no_evidence", key: null },
  { name: "computable: only a review", keyClass: "computable", evidence: () => [review(ans("4"), "approves")], status: "unkeyed", rule: "unkeyed.no_evidence" },
  // ---- code ----
  { name: "code: sandbox output", keyClass: "code", evidence: () => [tool("hello")], status: "verified", rule: "code.sandbox", key: ans("hello") },
  { name: "code: sandbox agrees with mark scheme", keyClass: "code", evidence: () => [tool("hello"), ms("hello")], status: "verified", rule: "code.sandbox" },
  { name: "code: mark scheme disagrees with sandbox", keyClass: "code", evidence: () => [tool("hello"), ms("bye")], status: "disputed", rule: "code.conflict" },
  { name: "code: no sandbox falls back to closed (mark scheme + solve)", keyClass: "code", evidence: () => [ms("hello"), solve("hello", "a")], status: "verified", rule: "closed.mark_scheme" },
  { name: "code: no sandbox, one solve", keyClass: "code", evidence: () => [solve("hello", "a")], status: "proposed", rule: "proposed.single_source" },
  // ---- closed ----
  { name: "closed: mark scheme with zero solves stays proposed", keyClass: "closed", evidence: () => [ms("b")], status: "proposed", rule: "proposed.single_source", key: ans("b") },
  { name: "closed: mark scheme with an agreeing solve", keyClass: "closed", evidence: () => [ms("b"), solve("b", "a")], status: "verified", rule: "closed.mark_scheme", key: ans("b") },
  { name: "closed: mark scheme with an unsure solve verifies", keyClass: "closed", evidence: () => [ms("b"), unsureSolve("a")], status: "verified", rule: "closed.mark_scheme" },
  { name: "closed: mark scheme contradicted by a solve", keyClass: "closed", evidence: () => [ms("b"), solve("c", "a")], status: "disputed", rule: "closed.mark_scheme_contradicted" },
  { name: "closed: mark scheme contradicted by one of two solves", keyClass: "closed", evidence: () => [ms("b"), solve("b", "a"), solve("c", "b")], status: "disputed", rule: "closed.mark_scheme_contradicted" },
  { name: "closed: mark scheme rejected by the AI reviewer", keyClass: "closed", evidence: () => [ms("b"), solve("b", "a"), review(ans("b"), "rejects")], status: "disputed", rule: "closed.mark_scheme_contradicted" },
  { name: "closed: review of another key does not touch the mark scheme", keyClass: "closed", evidence: () => [ms("b"), solve("b", "a"), review(ans("c"), "rejects")], status: "verified", rule: "closed.mark_scheme" },
  { name: "closed: tool value counts as a solve", keyClass: "closed", evidence: () => [ms("b"), tool("b")], status: "verified", rule: "closed.mark_scheme" },
  { name: "closed: two solves on different providers, reviewer approves", keyClass: "closed", evidence: () => [solve("b", "a"), solve("b", "c"), review(ans("b"), "approves")], status: "verified", rule: "closed.two_solves_reviewed", key: ans("b") },
  { name: "closed: two agreeing solves, reviewer rejects", keyClass: "closed", evidence: () => [solve("b", "a"), solve("b", "c"), review(ans("b"), "rejects")], status: "disputed", rule: "closed.reviewer_rejected" },
  { name: "closed: two agreeing solves, no review", keyClass: "closed", evidence: () => [solve("b", "a"), solve("b", "c")], status: "proposed", rule: "proposed.single_source", key: ans("b") },
  { name: "closed: two agreeing solves, latest review unsure", keyClass: "closed", evidence: () => [solve("b", "a"), solve("b", "c"), review(ans("b"), "rejects", 40), review(ans("b"), "unsure", 50)], status: "proposed", rule: "proposed.single_source" },
  { name: "closed: latest review decides (reject then approve)", keyClass: "closed", evidence: () => [solve("b", "a"), solve("b", "c"), review(ans("b"), "rejects", 40), review(ans("b"), "approves", 50)], status: "verified", rule: "closed.two_solves_reviewed" },
  { name: "closed: approval of a different key does not count", keyClass: "closed", evidence: () => [solve("b", "a"), solve("b", "c"), review(ans("c"), "approves")], status: "proposed", rule: "proposed.single_source" },
  { name: "closed: two solves from one provider are not a pair", keyClass: "closed", evidence: () => [solve("b", "a"), solve("b", "a"), review(ans("b"), "approves")], status: "proposed", rule: "proposed.single_source" },
  { name: "closed: solves from two providers disagree", keyClass: "closed", evidence: () => [solve("b", "a"), solve("c", "d")], status: "disputed", rule: "closed.solves_disagree" },
  { name: "closed: disagreement with unknown provider stays proposed", keyClass: "closed", evidence: () => [solve("b", "a"), solve("c", null)], status: "proposed", rule: "proposed.single_source" },
  { name: "closed: one solve", keyClass: "closed", evidence: () => [solve("b", "a")], status: "proposed", rule: "proposed.single_source", key: ans("b") },
  { name: "closed: an AI review alone never verifies", keyClass: "closed", evidence: () => [review(ans("b"), "approves")], status: "unkeyed", rule: "unkeyed.no_evidence" },
  // ---- open ----
  { name: "open: mark scheme marking points verify", keyClass: "open", evidence: () => [ms(marking(SCHEME))], status: "verified", rule: "open.mark_scheme", key: marking(SCHEME) },
  { name: "open: mark scheme rejected by review", keyClass: "open", evidence: () => [ms(marking(SCHEME)), review(marking(SCHEME), "rejects")], status: "disputed", rule: "open.mark_scheme_rejected" },
  { name: "open: two different mark schemes", keyClass: "open", evidence: () => [ms(marking(SCHEME)), ms(marking(OTHER_SCHEME))], status: "disputed", rule: "mark_schemes.disagree" },
  { name: "open: AI marking points only", keyClass: "open", evidence: () => [ev("ai_marking_points", "proposes", { value: marking(SCHEME) })], status: "proposed", rule: "open.ai_only", key: marking(SCHEME) },
  { name: "open: AI marking points approved stay proposed", keyClass: "open", evidence: () => [ev("ai_marking_points", "proposes", { value: marking(SCHEME) }), review(marking(SCHEME), "approves")], status: "proposed", rule: "open.ai_only" },
  { name: "open: AI marking points rejected", keyClass: "open", evidence: () => [ev("ai_marking_points", "proposes", { value: marking(SCHEME) }), review(marking(SCHEME), "rejects")], status: "unkeyed", rule: "open.ai_rejected", key: null },
  { name: "open: rejection of earlier points does not touch newer points", keyClass: "open", evidence: () => [ev("ai_marking_points", "proposes", { value: marking(OTHER_SCHEME), minute: 1 }), review(marking(OTHER_SCHEME), "rejects", 2), ev("ai_marking_points", "proposes", { value: marking(SCHEME), minute: 3 })], status: "proposed", rule: "open.ai_only", key: marking(SCHEME) },
  { name: "open: solves are ignored", keyClass: "open", evidence: () => [solve("b", "a"), solve("b", "c")], status: "unkeyed", rule: "unkeyed.no_evidence" },
  { name: "open: human approves marking points", keyClass: "open", evidence: () => [ev("ai_marking_points", "proposes", { value: marking(SCHEME) }), human("verify", "teacher", 90, marking(SCHEME))], status: "verified", rule: "human.verify" },
];

describe("resolveKey (every rule and precedence edge)", () => {
  for (const r of rows) {
    test(r.name, () => {
      const got = resolve(r.keyClass, r.evidence(), { ...(r.legacy !== undefined && { legacy: r.legacy }), ...(r.reports !== undefined && { reports: r.reports }) });
      expect({ status: got.status, rule: got.rule }).toEqual({ status: r.status, rule: r.rule });
      if (r.key !== undefined) expect(got.key).toEqual(r.key);
      if (got.status === "disputed" || got.status === "unkeyed") expect(got.key).toBeNull();
    });
  }

  test("evidence ids name the deciding rows", () => {
    const t = tool("4");
    const s = solve("4", "gemini");
    expect(resolve("computable", [t, solve("9", "x"), s]).evidence_ids).toEqual([t.id, s.id]);
  });

  test("deterministic: the same evidence in the same order gives the same answer", () => {
    const evidence = [solve("b", "a"), solve("b", "c"), review(ans("b"), "approves")];
    expect(resolve("closed", evidence)).toEqual(resolve("closed", evidence));
  });

  test("uses the question's own equivalence", () => {
    const input = { keyClass: "closed" as const, legacy: false, openWrongAnswerReports: [], evidence: [ms("B"), solve("b", "a")] };
    expect(resolveKey({ ...input, sameAnswer: (a, b) => answersAgree({ answer_type: "multiple_choice" }, a, b) }).status).toBe("verified");
    expect(resolveKey({ ...input, sameAnswer: (a, b) => a === b }).status).toBe("disputed");
  });
});

describe("key class, counting and practice use", () => {
  test("keyClassFor", () => {
    expect(keyClassFor("exact_value", "math", false)).toBe("computable");
    expect(keyClassFor("calculation", "statistics", false)).toBe("computable");
    expect(keyClassFor("calculation", "physics", false)).toBe("computable");
    expect(keyClassFor("exact_value", "programming", false)).toBe("closed");
    expect(keyClassFor("mcq", "math", false)).toBe("closed");
    expect(keyClassFor("code", "programming", true)).toBe("code");
    expect(keyClassFor("code", "programming", false)).toBe("closed");
    expect(keyClassFor("short_answer", "math", false)).toBe("open");
    expect(keyClassFor("essay", "communication", false)).toBe("open");
  });

  test("legacyKeyClass", () => {
    expect(legacyKeyClass("multiple_choice")).toBe("closed");
    expect(legacyKeyClass("exact_value")).toBe("closed");
    expect(legacyKeyClass("code")).toBe("code");
    expect(legacyKeyClass("free_text")).toBe("open");
  });

  test("keyCountsForMastery: only verified (and null) count; the open gate", () => {
    expect(OPEN_KEYS_COUNT_FOR_MASTERY).toBe(false);
    for (const c of ["computable", "code", "closed", "open", null] as const) {
      expect(keyCountsForMastery(null, c)).toBe(true);
      for (const s of ["unkeyed", "proposed", "disputed"] as const) expect(keyCountsForMastery(s, c)).toBe(false);
    }
    for (const c of ["computable", "code", "closed", null] as const) expect(keyCountsForMastery("verified", c)).toBe(true);
    expect(keyCountsForMastery("verified", "open")).toBe(false);
    expect(keyCountsForMastery("verified", "open", { openKeysCount: true })).toBe(true);
    expect(keyCountsForMastery("proposed", "open", { openKeysCount: true })).toBe(false);
  });

  test("practiceUse", () => {
    expect(practiceUse(null)).toBe("graded");
    expect(practiceUse("verified")).toBe("graded");
    expect(practiceUse("proposed")).toBe("graded_with_caveat");
    expect(practiceUse("unkeyed")).toBe("ungraded");
    expect(practiceUse("disputed")).toBe("ungraded");
  });
});

describe("canonical keys and rubrics", () => {
  test("canonicalKey is stable: point order and surrounding space do not matter", () => {
    const reordered: MarkingScheme = { ...SCHEME, points: [...SCHEME.points].reverse() };
    expect(canonicalKey(marking(reordered))).toBe(canonicalKey(marking(SCHEME)));
    expect(canonicalKey(ans(" 4 "))).toBe(canonicalKey(ans("4")));
    expect(canonicalKey(ans("4"))).not.toBe(canonicalKey(ans("5")));
    expect(canonicalKey(marking(SCHEME))).not.toBe(canonicalKey(marking({ ...SCHEME, partial_min: 2 })));
  });

  test("toRubric gives a valid worked_solution rubric", () => {
    const r = toRubric(SCHEME);
    expect(RubricSchema.parse(r)).toEqual(r);
    expect(rubricProblems(r)).toEqual([]);
    expect(r.profile).toBe("worked_solution");
    expect(r.must_include.map((c) => c.id)).toEqual(["p2", "p1"]);
    expect(toRubric({ points: [{ id: "a", description: "x", marks: 1 }], partial_min: 0 }).partial_min).toBe(0.5);
    expect(toRubric({ points: [{ id: "a", description: "x", marks: 1 }], partial_min: 3 }).partial_min).toBe(1);
  });

  test("answersAgree per answer type", () => {
    expect(answersAgree({ answer_type: "exact_value" }, "4", "4.0")).toBe(true);
    expect(answersAgree({ answer_type: "exact_value" }, "4", "5")).toBe(false);
    expect(answersAgree({ answer_type: "multiple_choice" }, "B", " b")).toBe(true);
    expect(answersAgree({ answer_type: "code" }, "hi\n", "hi")).toBe(true);
  });
});

import { describe, expect, test } from "bun:test";
import { loadCurriculum, user, type Db } from "@tutorio/db";
import { createTestDb } from "@tutorio/db/testing";
import type { TemplateAuthorOutput } from "./agents";
import type { Env } from "./env";
import { createLearningService } from "./index";
import type { RunEvent } from "@tutorio/core";
import { generateConceptQuestions } from "./generation";
import { INSTANCES_PER_TEMPLATE, templateFromAuthored, templatedDrafts } from "./templates";
import { agentOutput, createFakeGateway } from "./test-support";
import type { Result, StartTopicCourseInput } from "./types";

type Authored = TemplateAuthorOutput["result"]["templates"][number];

const HINTS = ["Undo the addition first.", "Then undo the multiplication.", "Check by putting x back in."];
const param = (name: string, min: number, max: number, extra: Partial<Authored["params"][number]> = {}): Authored["params"][number] => ({
  name,
  type: "int",
  min,
  max,
  decimals: 0,
  nonzero: false,
  ...extra,
});

const linear: Authored = {
  id: "linear",
  kind: "exact_value",
  prompt: "Solve {a}x {b:signed} = {c}. Enter the value of x.",
  is_transfer: false,
  difficulty: 2,
  params: [param("a", 2, 9), param("x", 1, 12), param("b", 1, 20)],
  derived: [{ name: "c", expr: "a*x + b" }],
  answer_expr: "x",
  answer_format: "integer",
  answer_decimals: 0,
  answer_unit: "",
  distractors: [],
  tolerance_rel: 0,
  hints: HINTS,
};

const fractions: Authored = {
  id: "fractions",
  kind: "multiple_choice",
  prompt: "Evaluate {a}/{b} + {c}/{d}.",
  is_transfer: false,
  difficulty: 2,
  params: [param("a", 1, 9), param("b", 2, 9), param("c", 1, 9), param("d", 2, 9)],
  derived: [],
  answer_expr: "a/b + c/d",
  answer_format: "fraction",
  answer_decimals: 0,
  answer_unit: "",
  distractors: [
    { misconception_key: "add-across", expr: "(a+c)/(b+d)" },
    { misconception_key: "multiply", expr: "(a*c)/(b*d)" },
    { misconception_key: "subtract", expr: "(a*d - c*b)/(b*d)" },
    { misconception_key: "add-numerators", expr: "(a+c)/(b*d)" },
  ],
  tolerance_rel: 0,
  hints: HINTS,
};

const percentage: Authored = {
  id: "percentage",
  kind: "exact_value",
  prompt: "A shop gives {p}% off a price of {N} naira. How many naira is the discount?",
  is_transfer: true,
  difficulty: 3,
  params: [param("p", 5, 95), param("N", 20, 400)],
  derived: [],
  answer_expr: "p/100*N",
  answer_format: "decimal",
  answer_decimals: 2,
  answer_unit: "naira",
  distractors: [],
  tolerance_rel: 0.01,
  hints: HINTS,
};

const broken: Authored = { ...linear, id: "broken", prompt: "Divide {a} by {z}.", params: [param("a", 1, 9), param("z", 0, 1)], derived: [], answer_expr: "a/z", answer_format: "decimal", answer_decimals: 2 };

const output = (templates: Authored[]): TemplateAuthorOutput["result"] => ({ templates });
const NO_KEYS: ReadonlySet<string> = new Set();

describe("templateFromAuthored", () => {
  test("rebuilds the core template from the flat shape", () => {
    const t = templateFromAuthored(percentage);
    expect(t?.answer).toEqual({ expr: "p/100*N", format: "decimal", decimals: 2, unit: "naira" });
    expect(t?.rule).toEqual({ tolerance_rel: 0.01, tolerance_abs: 0 });
  });

  test("an expression that does not parse is rejected, not run", () => {
    expect(templateFromAuthored({ ...linear, answer_expr: "x +" })).toBeNull();
    expect(templateFromAuthored({ ...linear, answer_expr: "__import__('os')" })).toBeNull();
  });
});

describe("templatedDrafts", () => {
  test("approved templates give code-computed drafts, several per template, each prompt different", () => {
    const batch = templatedDrafts(output([linear, fractions, percentage]), NO_KEYS);
    expect(batch.authored).toBe(3);
    expect(batch.approved).toBe(3);
    expect(batch.groups).toHaveLength(3);
    for (const g of batch.groups) {
      expect(g.drafts).toHaveLength(INSTANCES_PER_TEMPLATE);
      expect(new Set(g.drafts.map((d) => d.prompt)).size).toBe(INSTANCES_PER_TEMPLATE);
      for (const d of g.drafts) {
        expect(d.verification_tier).toBe("computed");
        expect(d.run_code).toBe("");
        expect(d.grading?.relTol).toBe(g.template.rule.tolerance_rel);
      }
    }
  });

  test("multiple choice drafts offer a-d with the code-computed key as the answer", () => {
    const batch = templatedDrafts(output([fractions]), new Set(["add-across"]));
    const d = batch.groups[0]?.drafts[0];
    expect(d?.options.map((o) => o.id)).toEqual(["a", "b", "c", "d"]);
    expect(d?.options.some((o) => o.id === d.answer)).toBe(true);
    expect(d?.wrong_answer_misconceptions.every((w) => w.misconception_key === "add-across")).toBe(true);
  });

  test("an exact-value draft with a unit tells the student what to enter", () => {
    const d = templatedDrafts(output([percentage]), NO_KEYS).groups[0]?.drafts[0];
    expect(d?.prompt).toEndWith("Give your answer as a number in naira.");
  });

  test("templates that fail the property checks, or repeat an id, are dropped", () => {
    const batch = templatedDrafts(output([broken, linear, { ...linear, prompt: "Solve again {a}x {b:signed} = {c}." }]), NO_KEYS);
    expect(batch.authored).toBe(3);
    expect(batch.approved).toBe(1);
    expect(batch.groups.map((g) => g.template.id)).toEqual(["linear"]);
  });

  test("a later round draws different questions", () => {
    const first = templatedDrafts(output([linear]), NO_KEYS, 0).groups[0]?.drafts.map((d) => d.prompt);
    const later = templatedDrafts(output([linear]), NO_KEYS, 500).groups[0]?.drafts.map((d) => d.prompt);
    expect(later).not.toEqual(first);
  });
});

describe("maths courses built from templates", () => {
  const request: StartTopicCourseInput = { topic: "Linear equations", goal: "class", level: "beginner", selfReportedConfidence: "low" };
  const plan = {
    out: agentOutput({
      domain: "math",
      refusal: "",
      canonical_topic: "linear equations",
      title: "Linear equations",
      concepts: [
        { key: "arithmetic", name: "Arithmetic", description: "Adding and multiplying.", prerequisite_keys: [], difficulty: 1, misconceptions: [] },
        { key: "solving", name: "Solving", description: "Undoing operations.", prerequisite_keys: ["arithmetic"], difficulty: 2, misconceptions: [] },
      ],
    }),
  };

  async function harness() {
    const db: Db = await createTestDb();
    await db.insert(user).values({ id: "alice", name: "alice", email: "alice@example.com" });
    let tick = Date.parse("2026-01-01T00:00:00Z");
    const fake = createFakeGateway();
    const svc = createLearningService({ db, gateway: fake.gateway, now: () => new Date((tick += 1000)), generation: {}, codeRunner: null });
    return { db, fake, svc };
  }

  const expectOk = <T,>(r: Result<T>): T => {
    if (!r.ok) throw new Error(`${r.error.code}: ${r.error.message}`);
    return r.value;
  };

  /** What an honest independent solver answers for the first two instances of each template. */
  const honestAnswers = (templates: Authored[]): string[] =>
    templatedDrafts(output(templates), NO_KEYS).groups.flatMap((g) => g.drafts.slice(0, 2).map((d) => d.answer));
  const solve = (answers: string[]) => ({ out: agentOutput({ answers: answers.map((answer, i) => ({ number: i + 1, answer })) }) });
  const authorOutput = (templates: Authored[]) => ({ out: agentOutput({ templates }) });

  test("keys come from code: the Examiner is never asked and every stored question is stamped computed", async () => {
    const templates = [linear, fractions, percentage];
    const h = await harness();
    h.fake.script("planner", plan);
    h.fake.script("template_author", authorOutput(templates), authorOutput(templates));
    h.fake.script("solver", solve(honestAnswers(templates)), solve(honestAnswers(templates)));
    const { targetConceptId } = expectOk(await h.svc.startTopicCourse("alice", request));
    expect(h.fake.callsFor("examiner")).toHaveLength(0);
    const stored = await loadCurriculum(h.db, targetConceptId.split("--")[0] ?? "");
    const questions = stored?.questions.filter((q) => q.concept_ids[0] === targetConceptId) ?? [];
    expect(questions).toHaveLength(templates.length * INSTANCES_PER_TEMPLATE);
    expect(questions.every((q) => q.verification_tier === "computed")).toBe(true);
    expect(questions.some((q) => q.grading !== undefined)).toBe(true);
  });

  test("recompute and independent solve report counts as run events", async () => {
    const templates = [linear, fractions, percentage];
    const h = await harness();
    h.fake.script("template_author", authorOutput(templates), authorOutput(templates));
    h.fake.script("solver", solve(honestAnswers(templates)), solve(honestAnswers(templates)));
    const events: RunEvent[] = [];
    let n = 0;
    const trace = { emit: (e: RunEvent) => { events.push(e); return Promise.resolve(); }, now: () => new Date(), newId: () => `run-${String((n += 1))}`, onError: () => undefined };
    const env: Env = {
      db: h.db, gateway: h.fake.gateway, now: () => new Date("2026-01-01T00:00:00Z"), newId: () => crypto.randomUUID(),
      maxLlmCalls: 100, runs: undefined, defaultSlug: undefined, curriculum: () => Promise.resolve(null),
      forgetCurriculum: () => undefined, codeRunner: null, onGenerationStats: undefined,
    };
    const concept = { key: "solving", name: "Solving", description: "Undoing operations.", prerequisite_keys: [], difficulty: 2, misconceptions: [] };
    await generateConceptQuestions(env, { userId: "alice", sessionId: null, budgetExceeded: false, trace }, { topic: "Linear equations", goal: "class", level: "beginner", domain: "math" }, [concept], concept);
    const done = new Map(events.filter((e) => e.state === "succeeded").map((e) => [e.stage, e.counts]));
    expect(done.get("recompute")).toMatchObject({ done: 3, total: 3, passed: 3, failed: 0 });
    expect(done.get("independent_solve")).toMatchObject({ total: templates.length * 2, passed: templates.length * 2 });
    expect(JSON.stringify(events)).not.toContain("Solve");
  });

  test("a template whose sample the independent solver contradicts is dropped as a whole", async () => {
    const templates = [linear, fractions, percentage];
    const answers = honestAnswers(templates);
    // The first template's first instance is solved differently: the formula behind that template is suspect.
    const wrong = [`${answers[0] ?? ""}9`, ...answers.slice(1)];
    const h = await harness();
    h.fake.script("planner", plan);
    h.fake.script("template_author", authorOutput(templates), authorOutput(templates));
    h.fake.script("solver", solve(wrong), solve(wrong));
    const { targetConceptId } = expectOk(await h.svc.startTopicCourse("alice", request));
    const stored = await loadCurriculum(h.db, targetConceptId.split("--")[0] ?? "");
    const questions = stored?.questions.filter((q) => q.concept_ids[0] === targetConceptId) ?? [];
    expect(questions).toHaveLength(2 * INSTANCES_PER_TEMPLATE);
    expect(questions.some((q) => q.prompt.startsWith("Solve "))).toBe(false);
  });

  test.each(["physics", "chemistry"] as const)("%s courses are built from templates and tell the author the domain and WAEC constants", async (domain) => {
    const velocity: Authored = {
      ...linear,
      id: "final-velocity",
      prompt: "A body starts at {u} m/s and accelerates at {a} m/s2 for {t} s. Find its final velocity in m/s.",
      params: [param("u", 0, 20), param("a", 1, 9), param("t", 2, 10)],
      derived: [],
      answer_expr: "u + a*t",
      answer_format: "decimal",
      answer_decimals: 1,
      answer_unit: "m/s",
      tolerance_rel: 0.01,
    };
    const moles: Authored = { ...velocity, id: "moles", prompt: "How many moles are in {u} g of a substance of molar mass {a} g/mol?", answer_expr: "u/a", answer_decimals: 2, answer_unit: "mol" };
    const templates = [velocity, moles, { ...percentage, is_transfer: true }];
    const h = await harness();
    h.fake.script("planner", { out: agentOutput({ domain, refusal: "", canonical_topic: `${domain} calculations`, title: "Calculations", concepts: [
      { key: "basics", name: "Basics", description: "Quantities and units.", prerequisite_keys: [], difficulty: 1, misconceptions: [] },
      { key: "calc", name: "Calculations", description: "Using the formula.", prerequisite_keys: ["basics"], difficulty: 2, misconceptions: [] },
    ] }) });
    h.fake.script("template_author", authorOutput(templates), authorOutput(templates));
    h.fake.script("solver", solve(honestAnswers(templates)), solve(honestAnswers(templates)));
    const { targetConceptId } = expectOk(await h.svc.startTopicCourse("alice", { ...request, topic: `${domain} calculations` }));
    const call = h.fake.callsFor("template_author")[0];
    expect(call?.user).toContain(`Domain: ${domain}`);
    expect(call?.system).toContain("g = 9.8 m/s2");
    expect(call?.system).toContain("Cl=35.5");
    expect(h.fake.callsFor("examiner")).toHaveLength(0);
    const stored = await loadCurriculum(h.db, targetConceptId.split("--")[0] ?? "");
    expect(stored?.generation?.domain).toBe(domain);
    expect(stored?.questions.filter((q) => q.concept_ids[0] === targetConceptId).every((q) => q.verification_tier === "computed")).toBe(true);
  });

  test("biology is still refused", async () => {
    const h = await harness();
    h.fake.script("planner", { out: agentOutput({ domain: "other", refusal: "", canonical_topic: "photosynthesis", title: "Photosynthesis", concepts: [] }) });
    const r = await h.svc.startTopicCourse("alice", { ...request, topic: "photosynthesis" });
    expect(r.ok).toBe(false);
    expect(r.ok ? "" : r.error.code).toBe("topic_not_supported");
  });

  test("when the template call fails, the Examiner is asked instead", async () => {
    const h = await harness();
    h.fake.script("planner", plan);
    // No template_author script: the call fails like an outage. The Examiner is unscripted too, so the course
    // fails, but only after the usual path was tried.
    const r = await h.svc.startTopicCourse("alice", request);
    expect(r.ok).toBe(false);
    expect(h.fake.callsFor("examiner").length).toBeGreaterThan(0);
  });
});

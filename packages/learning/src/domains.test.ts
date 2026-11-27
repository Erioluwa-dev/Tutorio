import { afterEach, describe, expect, test } from "bun:test";
import { unilagCs100FirstSemester, GENERATION_BENCHMARK } from "@tutorio/content";
import { courseIsC, type FactCard, type PlannedConcept } from "@tutorio/core";
import { listFactCardsBySyllabus, loadCurriculum, user, type Db } from "@tutorio/db";
import { createTestDb } from "@tutorio/db/testing";
import type { Env, Scope } from "./env";
import { filterBenchmarkResult, matchesSelection, parseSelection, renderReport, runGenerationBenchmark, selectBenchmark, summarize, summarizeByDomain, type BenchmarkRequest } from "./benchmark";
import { importFactCards, parseFactCards } from "./fact-cards-cli";
import { cardsForConcept, DEFAULT_GENERATION_LIMITS, enabledDomainsFor, extraDomainsFromEnv, generateConceptQuestions, type GenerationStats } from "./generation";
import { createLearningService } from "./index";
import { examinerPrompt, plannerPrompt, templateAuthorPrompt } from "./prompts";
import { createPyodideRunner, type CodeRunner, type RunOptions, type RunResult } from "./sandbox";
import { agentOutput, createFakeGateway } from "./test-support";
import type { Result, StartTopicCourseInput } from "./types";

// E-016: new domains, statistics and the grounded path. Everything runs on the fake gateway.

function expectOk<T>(r: Result<T>): T {
  if (!r.ok) throw new Error(`${r.error.code}: ${r.error.message}`);
  return r.value;
}

async function harness(opts: { generation?: Parameters<typeof createLearningService>[0]["generation"]; codeRunner?: CodeRunner | null; onStats?: (s: GenerationStats) => void } = {}) {
  const db: Db = await createTestDb();
  await db.insert(user).values({ id: "alice", name: "alice", email: "alice@example.com" });
  let tick = Date.parse("2026-01-01T00:00:00Z");
  const fake = createFakeGateway();
  const svc = createLearningService({
    db,
    gateway: fake.gateway,
    now: () => new Date((tick += 1000)),
    generation: opts.generation ?? {},
    codeRunner: opts.codeRunner ?? null,
    ...(opts.onStats !== undefined && { onGenerationStats: opts.onStats }),
  });
  return { db, fake, svc };
}

const request = (topic: string): StartTopicCourseInput => ({ topic, goal: "exam", level: "beginner", selfReportedConfidence: "low" });

const plan = (domain: string, topic: string, concepts: [string, string][]) =>
  agentOutput({
    domain,
    refusal: "",
    canonical_topic: topic,
    title: topic,
    concepts: concepts.map(([name, description], i) => ({
      key: name.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
      name,
      description,
      prerequisite_keys: i === 0 ? [] : [(concepts[i - 1]?.[0] ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "-")],
      difficulty: i + 1,
      misconceptions: [],
    })),
  });

const draft = (extra: Record<string, unknown>) => ({
  kind: "multiple_choice",
  prompt: "",
  options: [],
  answer: "",
  hints: ["Think about the definition.", "Recall the lecture.", "Eliminate the odd one out."],
  difficulty: 2,
  is_transfer: false,
  wrong_answer_misconceptions: [],
  rubric_criteria: [],
  rubric_mistakes: [],
  rubric_no_credit: [],
  rubric_partial_min: 0,
  run_code: "",
  run_language: "python",
  ...extra,
});

const options = (...texts: string[]) => texts.map((text, i) => ({ id: "abcd"[i] ?? "d", text }));
const mc = (prompt: string, texts: string[], answer: string, extra: Record<string, unknown> = {}) => draft({ prompt, options: options(...texts), answer, ...extra });
const examine = (drafts: unknown[]) => ({ out: agentOutput({ questions: drafts }) });
const solve = (answers: string[]) => ({ out: agentOutput({ answers: answers.map((answer, i) => ({ number: i + 1, answer })) }) });
const storedQuestions = async (h: { db: Db }, slug: string) => (await loadCurriculum(h.db, slug))?.questions ?? [];

describe("the domain gate (D-25)", () => {
  test("the new domains are off by default and a pilot list adds them outside production only", () => {
    expect(enabledDomainsFor({})).toEqual(["programming", "math", "physics", "chemistry"]);
    expect(enabledDomainsFor({ GENERATION_EXTRA_DOMAINS: "communication, Social_Studies" })).toEqual(["programming", "math", "physics", "chemistry", "communication", "social_studies"]);
    expect(enabledDomainsFor({ NODE_ENV: "development", GENERATION_EXTRA_DOMAINS: "computing" })).toContain("computing");
    // Ignored in production, whatever it says.
    expect(enabledDomainsFor({ NODE_ENV: "production", GENERATION_EXTRA_DOMAINS: "communication,computing,social_studies" })).toEqual(["programming", "math", "physics", "chemistry"]);
    expect(extraDomainsFromEnv({ NODE_ENV: "production", GENERATION_EXTRA_DOMAINS: "computing" })).toEqual([]);
  });

  test("the planner is told about each new domain, and that history outside Nigeria is not one", () => {
    const system = plannerPrompt({ topic: "anything", goal: "exam", level: "beginner" }).system;
    for (const domain of ["communication", "computing", "social_studies"]) expect(system).toContain(domain);
    expect(system).toContain("statistics");
    expect(system).toContain("history and politics outside Nigeria and Africa");
  });

  test("names that are not domains, and `other`, are ignored; repeats count once", () => {
    expect(extraDomainsFromEnv({ GENERATION_EXTRA_DOMAINS: "computing,computing,biology,other,,  " })).toEqual(["computing"]);
  });

  describe("the default limits read the environment when a service is built", () => {
    const saved = { extra: process.env["GENERATION_EXTRA_DOMAINS"], node: process.env["NODE_ENV"] };
    afterEach(() => {
      Reflect.deleteProperty(process.env, "GENERATION_EXTRA_DOMAINS");
      Reflect.deleteProperty(process.env, "NODE_ENV");
      if (saved.extra !== undefined) process.env["GENERATION_EXTRA_DOMAINS"] = saved.extra;
      if (saved.node !== undefined) process.env["NODE_ENV"] = saved.node;
    });

    test("with and without the override, and never in production", () => {
      delete process.env["GENERATION_EXTRA_DOMAINS"];
      expect(DEFAULT_GENERATION_LIMITS.enabledDomains).not.toContain("communication");
      process.env["GENERATION_EXTRA_DOMAINS"] = "communication";
      process.env["NODE_ENV"] = "development";
      expect({ ...DEFAULT_GENERATION_LIMITS }.enabledDomains).toContain("communication");
      process.env["NODE_ENV"] = "production";
      expect({ ...DEFAULT_GENERATION_LIMITS }.enabledDomains).not.toContain("communication");
    });
  });

  test("a request in a new domain is refused until the domain is enabled, then builds a course", async () => {
    const topic = "subject-verb agreement";
    const concepts: [string, string][] = [
      ["Singular and plural subjects", "Telling whether the subject is singular or plural."],
      ["Agreement rules", "Making the verb agree with its subject."],
    ];
    const off = await harness();
    off.fake.script("planner", { out: plan("communication", topic, concepts) });
    const refused = await off.svc.startTopicCourse("alice", request(topic));
    expect(refused.ok ? null : refused.error.code).toBe("topic_not_supported");
    expect(refused.ok ? null : refused.error.details).toEqual({ domain: "communication" });
    expect(off.fake.callsFor("examiner")).toHaveLength(0);

    const drafts = [
      mc("Which sentence is correct?", ["The boys plays.", "The boys play.", "The boy play."], "b"),
      mc("Choose the correct verb: She ___ home.", ["go", "goes", "going"], "b"),
      mc("Which subject takes 'is'?", ["The books", "The book", "Books"], "b"),
      mc("Which verb agrees with 'The team of players'?", ["are", "is", "were"], "b"),
      mc("A notice reads 'Neither of the students are late'. Which correction is right?", ["is late", "were late", "are lates"], "a", { is_transfer: true }),
    ];
    const on = await harness({ generation: { enabledDomains: enabledDomainsFor({ GENERATION_EXTRA_DOMAINS: "communication" }) } });
    on.fake.script("planner", { out: plan("communication", topic, concepts) });
    on.fake.script("examiner", examine(drafts), examine(drafts));
    on.fake.script("solver", solve(["b", "b", "b", "b", "a"]), solve(["b", "b", "b", "b", "a"]));
    const { targetConceptId } = expectOk(await on.svc.startTopicCourse("alice", request(topic)));
    const stored = await storedQuestions(on, targetConceptId.split("--")[0] ?? "");
    expect(stored.length).toBe(10);
    expect(stored.every((q) => q.verification_tier === "model_agreed")).toBe(true);
    expect((await loadCurriculum(on.db, targetConceptId.split("--")[0] ?? ""))?.generation?.domain).toBe("communication");
    // The factual guidance reached the examiner, and no program was asked for.
    expect(on.fake.callsFor("examiner")[0]?.system).toContain("descriptive subject");
    expect(on.fake.callsFor("template_author")).toHaveLength(0);
  });
});

describe("fake-provider generation in each new domain", () => {
  const cases = [
    { domain: "communication", topic: "paragraph writing", concepts: [["Topic sentences", "The sentence that states a paragraph's main idea."], ["Supporting details", "Evidence that develops the main idea."]] },
    { domain: "computing", topic: "types of software", concepts: [["System software", "Programs that manage the hardware."], ["Application software", "Programs that do a user's task."]] },
    { domain: "social_studies", topic: "cultures of Nigeria", concepts: [["Major ethnic groups", "The largest peoples of Nigeria."], ["Cultural heritage", "Customs and monuments passed down."]] },
  ] as const;

  for (const c of cases) {
    test(`${c.domain}: multiple choice and short exact answers are kept after an independent solve, with no numeric-only rule`, async () => {
      const drafts = [
        mc("Which statement is correct?", ["First", "Second", "Third"], "b"),
        mc("Which statement is wrong?", ["Fourth", "Fifth", "Sixth"], "c"),
        mc("Pick the best definition.", ["Seventh", "Eighth", "Ninth"], "a"),
        draft({ kind: "exact_value", prompt: "Give the standard acronym for the memory that loses its contents without power (letters only).", answer: "RAM" }),
        mc("Apply it to this situation.", ["Tenth", "Eleventh", "Twelfth"], "b", { is_transfer: true }),
      ];
      const answers = ["b", "c", "a", "RAM", "b"];
      const h = await harness({ generation: { enabledDomains: [c.domain] } });
      h.fake.script("planner", { out: plan(c.domain, c.topic, c.concepts.map(([n, d]) => [n, d])) });
      h.fake.script("examiner", examine(drafts), examine(drafts));
      h.fake.script("solver", solve(answers), solve(answers));
      const { targetConceptId } = expectOk(await h.svc.startTopicCourse("alice", request(c.topic)));
      const stored = await storedQuestions(h, targetConceptId.split("--")[0] ?? "");
      expect(stored.filter((q) => q.concept_ids[0] === targetConceptId).map((q) => q.expected_answer)).toEqual(["b", "c", "a", "RAM", "b"]);
      expect(stored.some((q) => q.is_transfer)).toBe(true);
      expect((await loadCurriculum(h.db, targetConceptId.split("--")[0] ?? ""))?.generation?.domain).toBe(c.domain);
    });
  }

  test("a descriptive draft that carries a program to run is rejected before anyone solves it", async () => {
    const drafts = [
      mc("Which is system software?", ["Word", "Linux", "Excel"], "b", { run_code: "print('b')" }),
      mc("Which is application software?", ["Windows", "Linux", "Excel"], "c"),
      mc("Which manages hardware?", ["Driver", "Game", "Browser"], "a"),
      mc("Which is firmware?", ["BIOS", "Game", "Browser"], "a"),
      mc("Apply it: which fits a printer?", ["Driver", "Game", "Browser"], "a", { is_transfer: true }),
    ];
    const h = await harness({ generation: { enabledDomains: ["computing"] } });
    h.fake.script("planner", { out: plan("computing", "types of software", [["System software", "Manages hardware."], ["Application software", "User tasks."]]) });
    h.fake.script("examiner", examine(drafts), examine(drafts));
    h.fake.script("solver", solve(["c", "a", "a", "a"]), solve(["c", "a", "a", "a"]));
    expectOk(await h.svc.startTopicCourse("alice", request("types of software")));
    // Four drafts reach the solver, not five.
    expect(h.fake.callsFor("solver")[0]?.user).not.toContain("Which is system software?");
  });
});

describe("factual concepts with fact cards use the grounded path (D-25)", () => {
  const card = (id: string, text: string): FactCard => ({ id, syllabus_code: "UNILAG:COS101", subject: "Introduction to Computing Sciences", version: "1", text });
  const cards = [
    card("c1", "System software manages the computer hardware and runs application software."),
    card("c2", "Application software helps a user to complete a task such as writing a letter."),
    card("c3", "A compiler translates a program written in a high level language into machine code."),
  ];
  const concept: PlannedConcept = { key: "software", name: "Types of software", description: "System software and application software.", prerequisite_keys: [], difficulty: 2, misconceptions: [] };
  const ctx = { domain: "computing" as const, topic: "COS101 Introduction to Computing Sciences", goal: "exam", level: "beginner" };

  async function envFor() {
    const db: Db = await createTestDb();
    const fake = createFakeGateway();
    let n = 0;
    const env: Env = {
      db,
      gateway: fake.gateway,
      now: () => new Date("2026-01-01T00:00:00Z"),
      newId: () => `id-${String((n += 1))}`,
      maxLlmCalls: 100,
      runs: undefined,
      defaultSlug: undefined,
      curriculum: () => Promise.resolve(null),
      forgetCurriculum: () => undefined,
      codeRunner: null,
      onGenerationStats: undefined,
    };
    const scope: Scope = { userId: "alice", sessionId: null, budgetExceeded: false };
    return { fake, env, scope };
  }

  const grounded = (cardId: string, span: string, prompt: string, answerText: string) => ({
    card_id: cardId,
    span,
    prompt,
    options: options(answerText, "Something else", "Another thing"),
    answer: "a",
    hints: ["Recall the card.", "Think about the purpose.", "Which option matches the purpose?"],
    difficulty: 2,
  });
  const written = [
    grounded("c1", "manages the computer hardware", "What does system software do?", "Manages the computer hardware"),
    grounded("c2", "helps a user to complete a task", "What does application software help a user to do?", "Complete a task"),
    grounded("c1", "runs application software", "What does system software also do?", "Runs application software"),
  ];
  const judgments = [
    { number: 1, verdict: "entailed", quote: "manages the computer hardware" },
    { number: 2, verdict: "entailed", quote: "helps a user to complete a task" },
    { number: 3, verdict: "entailed", quote: "runs application software" },
  ];
  const transfer = mc("A school buys a tool for typing reports. What kind of software is it?", ["Application software", "System software", "Firmware"], "a", { is_transfer: true });

  test("with cards the practice questions are grounded; the transfer question still comes from the examiner and the solver", async () => {
    const h = await envFor();
    h.fake.script("fact_examiner", { out: agentOutput({ questions: written }) });
    h.fake.script("entailment_judge", { out: agentOutput({ judgments }) });
    h.fake.script("examiner", examine([transfer]));
    h.fake.script("solver", solve(["a"]));
    const drafts = await generateConceptQuestions(h.env, h.scope, ctx, [concept], concept, cards);
    expect(drafts?.map((d) => d.verification_tier)).toEqual(["grounded", "grounded", "grounded", "model_agreed"]);
    expect(h.fake.callsFor("fact_examiner")).toHaveLength(1);
    // The fact examiner saw the cards that speak to the concept and nothing else.
    expect(h.fake.callsFor("fact_examiner")[0]?.user).toContain("System software manages");
    expect(h.fake.callsFor("fact_examiner")[0]?.user).not.toContain("compiler");
  });

  test("a draft the cards do not confirm never reaches a student", async () => {
    const h = await envFor();
    h.fake.script("fact_examiner", { out: agentOutput({ questions: written }) }, { out: agentOutput({ questions: [] }) });
    h.fake.script("entailment_judge", { out: agentOutput({ judgments: [judgments[0], { number: 2, verdict: "not_stated", quote: "" }, judgments[2]] }) });
    h.fake.script("examiner", examine([transfer]), examine([transfer]));
    h.fake.script("solver", solve(["a"]), solve(["a"]));
    const drafts = await generateConceptQuestions(h.env, h.scope, ctx, [concept], concept, cards);
    // Two confirmed questions are fewer than the three practice questions a concept needs, so the concept fails.
    expect(drafts).toBeNull();
  });

  test("without cards (or none that speak to the concept) it is examiner plus independent solve", async () => {
    const practice = [
      mc("Which is system software?", ["Linux", "Word", "Excel"], "a"),
      mc("Which is application software?", ["Driver", "Word", "BIOS"], "b"),
      mc("Which manages hardware?", ["Game", "Browser", "Kernel"], "c"),
    ];
    for (const given of [[], [card("x", "A router forwards packets between networks.")]]) {
      const h = await envFor();
      h.fake.script("examiner", examine([...practice, transfer]));
      h.fake.script("solver", solve(["a", "b", "c", "a"]));
      const drafts = await generateConceptQuestions(h.env, h.scope, ctx, [concept], concept, given);
      expect(drafts?.map((d) => d.verification_tier)).toEqual(["model_agreed", "model_agreed", "model_agreed", "model_agreed"]);
      expect(h.fake.callsFor("fact_examiner")).toHaveLength(0);
    }
  });

  test("cards are ranked by the words they share with the concept", () => {
    expect(cardsForConcept(cards, concept).map((c) => c.id)).toEqual(["c1", "c2"]);
    expect(cardsForConcept(cards, { name: "Cooking", description: "Boiling water." })).toEqual([]);
  });

  test("a programming concept never uses cards", async () => {
    const h = await envFor();
    h.fake.script("examiner", examine([]), examine([]));
    await generateConceptQuestions(h.env, h.scope, { ...ctx, domain: "programming" }, [concept], concept, cards);
    expect(h.fake.callsFor("fact_examiner")).toHaveLength(0);
  });
});

describe("fact card import", () => {
  const FILE = [
    "// reviewed by the course lecturer",
    "# UNILAG:COS101 | Introduction to Computing Sciences",
    "A computer accepts data,",
    "processes it and produces output.",
    "",
    "An operating system manages hardware.",
    "",
    "# unilag:gst111 | Use of English",
    "A topic sentence states the main idea of a paragraph.",
  ].join("\n");

  test("parses headers, joins wrapped lines and skips comments", () => {
    expect(parseFactCards(FILE)).toEqual([
      { syllabusCode: "UNILAG:COS101", subject: "Introduction to Computing Sciences", text: "A computer accepts data, processes it and produces output." },
      { syllabusCode: "UNILAG:COS101", subject: "Introduction to Computing Sciences", text: "An operating system manages hardware." },
      { syllabusCode: "UNILAG:GST111", subject: "Use of English", text: "A topic sentence states the main idea of a paragraph." },
    ]);
    expect(() => parseFactCards("A card with no header.")).toThrow("before the first");
    expect(() => parseFactCards("# not a header\ntext")).toThrow("line 1");
  });

  test("importing twice stores each card once, and a dry run stores nothing", async () => {
    const db = await createTestDb();
    const cards = parseFactCards(FILE);
    expect(await importFactCards(db, cards, { dryRun: true })).toEqual({ added: 3, skipped: 0 });
    expect(await listFactCardsBySyllabus(db, "UNILAG:COS101")).toHaveLength(0);
    expect(await importFactCards(db, cards)).toEqual({ added: 3, skipped: 0 });
    expect(await importFactCards(db, cards)).toEqual({ added: 0, skipped: 3 });
    expect((await listFactCardsBySyllabus(db, "UNILAG:COS101")).map((c) => c.text)).toHaveLength(2);
    expect(await listFactCardsBySyllabus(db, "UNILAG:GST111")).toHaveLength(1);
  });
});

describe("statistics (D-26)", () => {
  const topic = "descriptive statistics";
  const concepts: [string, string][] = [
    ["Measures of location", "Mean, median and mode of a dataset."],
    ["Measures of dispersion", "Range, variance and standard deviation of a dataset."],
  ];
  const data = "[4, 8, 6, 5, 3, 7]";
  const meanProgram = `import statistics\nprint(statistics.mean(${data}))`;
  const sdProgram = `import statistics\nfrom mpmath import mp, mpf\nmp.dps = 30\nprint(round(float(mp.sqrt(mpf(statistics.variance(${data})))), 2))`;
  const stat = (prompt: string, answer: string, code: string, extra: Record<string, unknown> = {}) => draft({ kind: "exact_value", prompt: `${prompt} Data: ${data}.`, answer, run_code: code, ...extra });
  const drafts = [
    stat("Find the mean.", "5.5", meanProgram),
    stat("Find the sample standard deviation, to 2 decimal places.", "1.87", sdProgram),
    stat("Find the mean of the same data again, in other words.", "5.5", meanProgram.replace("mean", "fmean")),
    stat("Find the sample standard deviation to 2 d.p. (SPSS style).", "1.87", `${sdProgram}\n# spss`),
    stat("A transfer: the mean after adding the value 5.5.", "5.5", meanProgram, { is_transfer: true }),
  ];

  /** A sandbox that answers from a table and records the options of every call. */
  const tableRunner = (outputs: Record<string, string>): CodeRunner & { options: (RunOptions | undefined)[]; sources: string[][] } => {
    const seen: (RunOptions | undefined)[] = [];
    const sources: string[][] = [];
    return {
      options: seen,
      sources,
      run: (programs, runOptions) => {
        const ran = programs.map((p) => (typeof p === "string" ? p : p.source));
        seen.push(runOptions);
        sources.push(ran);
        return Promise.resolve(ran.map((p): RunResult => (outputs[p] === undefined ? { ok: false, error: "unknown" } : { ok: true, stdout: `${outputs[p]}\n` })));
      },
    };
  };

  test("programs that import mpmath run with the wheels loaded, the others without; keys need the program and an independent solve to agree", async () => {
    const outputs: Record<string, string> = {
      [meanProgram]: "5.5",
      [meanProgram.replace("mean", "fmean")]: "5.5",
      [sdProgram]: "1.87",
      [`${sdProgram}\n# spss`]: "1.87",
    };
    const runner = tableRunner(outputs);
    const stats: GenerationStats[] = [];
    const h = await harness({ codeRunner: runner, onStats: (s) => stats.push(s) });
    h.fake.script("planner", { out: plan("math", topic, concepts) });
    h.fake.script("examiner", examine(drafts), examine(drafts));
    // The solver disagrees about the third draft only.
    const answers = ["5.5", "1.87", "6", "1.87", "5.5"];
    h.fake.script("solver", solve(answers), solve(answers));
    const { targetConceptId } = expectOk(await h.svc.startTopicCourse("alice", request(topic)));
    expect(runner.options.some((o) => o?.sympy === true)).toBe(true);
    expect(runner.options.some((o) => o === undefined)).toBe(true);
    // Each call carried only programs of its own kind.
    runner.sources.forEach((batch, i) => {
      const needs = runner.options[i]?.sympy === true;
      expect(batch.every((s) => s.includes("mpmath") === needs)).toBe(true);
    });
    const stored = await storedQuestions(h, targetConceptId.split("--")[0] ?? "");
    const prompts = stored.filter((q) => q.concept_ids[0] === targetConceptId).map((q) => q.prompt);
    expect(prompts.some((p) => p.includes("in other words"))).toBe(false);
    expect(prompts.filter((p) => p.includes("standard deviation"))).toHaveLength(2);
    expect(stored.every((q) => q.verification_tier === "computed")).toBe(true);
    expect(stats[0]?.executionAgreed).toBeGreaterThan(0);
  });

  test("a key the program computes but the independent solve contradicts is dropped (the model's program is not trusted alone)", async () => {
    const runner = tableRunner({ [meanProgram]: "5.5", [sdProgram]: "1.87", [`${sdProgram}\n# spss`]: "1.87", [meanProgram.replace("mean", "fmean")]: "5.5" });
    const h = await harness({ codeRunner: runner });
    h.fake.script("planner", { out: plan("math", topic, concepts) });
    h.fake.script("examiner", examine(drafts), examine(drafts));
    h.fake.script("solver", solve(["9", "9", "9", "9", "9"]), solve(["9", "9", "9", "9", "9"]));
    const r = await h.svc.startTopicCourse("alice", request(topic));
    expect(r.ok ? null : r.error.code).toBe("generation_failed");
  });

  test("the examiner and the template author get statistics guidance for a statistics concept, and only then", () => {
    const c = { key: "dispersion", name: "Measures of dispersion", description: "Range, variance and standard deviation." };
    const base = { domain: "math" as const, goal: "exam", level: "intermediate", prerequisites: [], misconceptions: [], avoid: [] };
    const stats = examinerPrompt({ ...base, topic: "STA111 Descriptive Statistics", concept: c }).system;
    expect(stats).toContain("statistics module");
    expect(stats).toContain("mpmath");
    expect(stats).toContain("No SciPy");
    expect(stats).toContain("skewness");
    const algebra = examinerPrompt({ ...base, topic: "MTH101 Elementary Mathematics", concept: { key: "q", name: "Quadratic equations", description: "Solve by factoring." } }).system;
    expect(algebra).not.toContain("mpmath");
    const template = templateAuthorPrompt({ domain: "math", topic: "STA111 Descriptive Statistics", goal: "exam", level: "intermediate", concept: c, misconceptions: [] }).system;
    expect(template).toContain("Statistics concept");
    expect(template).toContain("cannot sort");
    expect(templateAuthorPrompt({ domain: "math", topic: "Algebra", goal: "exam", level: "beginner", concept: { key: "q", name: "Quadratics", description: "Factoring." }, misconceptions: [] }).system).not.toContain("Statistics concept");
  });

  test("a real sandbox runs a statistics program with the statistics module and mpmath", async () => {
    const real = createPyodideRunner();
    expect(real).not.toBeNull();
    const out = await real?.run([sdProgram, "import statistics\nprint(statistics.quantiles([1, 2, 3, 4, 5, 6, 7, 8], n=4, method='exclusive'))"], { sympy: true });
    expect(out?.[0]).toEqual({ ok: true, stdout: "1.87\n" });
    expect(out?.[1]).toEqual({ ok: true, stdout: "[2.25, 4.5, 6.75]\n" });
  }, 120_000);
});

describe("LAG-CSC103 is taught in C (E-016)", () => {
  const csc103 = unilagCs100FirstSemester.find((m) => m.code === "LAG-CSC103");
  const topic = `${csc103?.code ?? ""} ${csc103?.title ?? ""}`;
  const program = (n: number) => `#include <stdio.h>\nint main(void) {\n  printf("%d\\n", ${String(n)});\n  return 0;\n}`;
  const cDraft = (n: number, answer: string, extra: Record<string, unknown> = {}) =>
    draft({ kind: "exact_value", prompt: `What does this C program print?\n\n\`\`\`c\n${program(n)}\n\`\`\``, answer, run_code: program(n), run_language: "c", ...extra });
  const pythonDraft = draft({ kind: "exact_value", prompt: "What does this print?\n\n```python\nprint(7)\n```", answer: "7", run_code: "print(7)", run_language: "python" });

  test("the module topic names C, and the examiner is told every program is C", () => {
    expect(csc103?.domain).toBe("programming");
    expect(courseIsC(topic)).toBe(true);
    expect(courseIsC("CSC106 Introduction to Computer Programming (Python and C)")).toBe(false);
    const system = examinerPrompt({
      domain: "programming",
      topic,
      goal: "exam",
      level: "intermediate",
      concept: { key: "pointers", name: "Pointers", description: "Addresses and dereferencing." },
      prerequisites: [],
      misconceptions: [],
      avoid: [],
    }).system;
    expect(system).toContain("This pass is for C-language questions");
    expect(examinerPrompt({ domain: "programming", topic: "recursion", goal: "class", level: "beginner", concept: { key: "r", name: "R", description: "R" }, prerequisites: [], misconceptions: [], avoid: [] }).system).not.toContain("This course is taught in C");
    const common = { domain: "programming" as const, topic: "CSC106", goal: "exam", level: "intermediate", concept: { key: "a", name: "Algorithms", description: "Tracing." }, prerequisites: [], misconceptions: [], avoid: [] };
    expect(examinerPrompt({ ...common, language: "python" }).system).toContain("run_language: python");
    expect(examinerPrompt({ ...common, language: "c" }).system).toContain("run_language: c");
    expect(examinerPrompt({ ...common, language: "neutral" }).system).toContain("language-neutral pseudocode");
    expect(examinerPrompt({ ...common, language: "neutral" }).system).toContain("complete Python reference program");
  });

  test("code drafts generated for it carry run_language c; a Python program in a C course is dropped", async () => {
    const outputs: Record<string, string> = Object.fromEntries([1, 2, 3, 4].map((n) => [program(n), String(n)]));
    const ran: string[] = [];
    const runner: CodeRunner = {
      supports: () => true,
      run: (programs) => {
        const sources = programs.map((p) => (typeof p === "string" ? p : p.source));
        ran.push(...sources);
        return Promise.resolve(sources.map((s): RunResult => (outputs[s] === undefined ? { ok: false, error: "unknown" } : { ok: true, stdout: `${outputs[s] ?? ""}\n`, exitCode: 0, warnings: [] })));
      },
    };
    const db: Db = await createTestDb();
    const fake = createFakeGateway();
    const env: Env = {
      db,
      gateway: fake.gateway,
      now: () => new Date("2026-01-01T00:00:00Z"),
      newId: () => "id",
      maxLlmCalls: 100,
      runs: undefined,
      defaultSlug: undefined,
      curriculum: () => Promise.resolve(null),
      forgetCurriculum: () => undefined,
      codeRunner: runner,
      onGenerationStats: undefined,
    };
    const concept: PlannedConcept = { key: "pointers", name: "Pointers", description: "Addresses.", prerequisite_keys: [], difficulty: 2, misconceptions: [] };
    fake.script("examiner", examine([cDraft(1, "1"), cDraft(2, "2"), cDraft(3, "3"), cDraft(4, "4", { is_transfer: true }), pythonDraft]));
    const drafts = await generateConceptQuestions(env, { userId: "alice", sessionId: null, budgetExceeded: false }, { domain: "programming", topic, goal: "exam", level: "intermediate" }, [concept], concept);
    expect(drafts).toHaveLength(4);
    expect(drafts?.every((d) => d.run_code.trim() === "" || d.run_language === "c")).toBe(true);
    expect(drafts?.filter((d) => d.run_language === "c")).toHaveLength(4);
    expect(drafts?.every((d) => d.verification_tier === "computed")).toBe(true);
    expect(ran).not.toContain("print(7)");
  });

  test("neutral trace drafts survive only when the real Python reference program confirms their key", async () => {
    const db: Db = await createTestDb();
    const fake = createFakeGateway();
    const pythonRunner = createPyodideRunner();
    const env: Env = {
      db, gateway: fake.gateway, now: () => new Date("2026-01-01T00:00:00Z"), newId: () => crypto.randomUUID(),
      maxLlmCalls: 100, runs: undefined, defaultSlug: undefined, curriculum: () => Promise.resolve(null),
      forgetCurriculum: () => undefined, codeRunner: pythonRunner === null ? null : {
        supports: (language) => language === "python",
        run: async (programs, options) => {
          const result = await pythonRunner.run(programs, options);
          return result;
        },
      }, onGenerationStats: undefined,
    };
    const trace = (id: number, expression: string, answer: string, is_transfer = false) => draft({
      kind: "exact_value", prompt: `Trace pseudocode ${String(id)}: calculate ${expression}. What value is stored?`, answer,
      run_code: `print(${expression})`, run_language: "python", is_transfer,
    });
    const generated = [trace(1, "3 + 2 * 2", "7"), trace(2, "8 - 3", "5"), trace(3, "4 * 2", "8"), trace(4, "12 / 3", "4", true)];
    fake.script("examiner", examine(generated));
    const concept: PlannedConcept = { key: "trace", name: "Tracing", description: "Track values through algorithms.", prerequisite_keys: [], difficulty: 2, misconceptions: [] };
    const result = await generateConceptQuestions(env, { userId: "alice", sessionId: null, budgetExceeded: false }, { domain: "programming", topic: "CSC106", goal: "exam", level: "intermediate" }, [concept], concept, [], "neutral");
    expect(result).toHaveLength(4);
    expect(result?.every((q) => q.language_tag === "neutral" && q.verification_tier === "computed")).toBe(true);
  }, 90_000);
});

describe("the benchmark (G-009)", () => {
  const count = (pred: (r: BenchmarkRequest) => boolean): number => GENERATION_BENCHMARK.filter(pred).length;

  test("every new domain and statistics have at least 8 requests, and the refusals cover the new domains", () => {
    for (const domain of ["communication", "computing", "social_studies"]) expect(count((r) => r.expect === domain)).toBeGreaterThanOrEqual(8);
    expect(count((r) => r.area === "statistics")).toBeGreaterThanOrEqual(8);
    expect(GENERATION_BENCHMARK.filter((r) => r.area === "statistics").every((r) => r.expect === "math")).toBe(true);
    const refusals = GENERATION_BENCHMARK.filter((r) => r.expect === "refuse").map((r) => r.topic);
    expect(refusals.some((t) => /ransomware/.test(t))).toBe(true);
    expect(refusals.some((t) => /superior/.test(t))).toBe(true);
  });

  test("a selection keeps its domains, the statistics area and every refusal; a typo is an error", () => {
    const only = selectBenchmark(GENERATION_BENCHMARK, [], parseSelection("computing"));
    expect(only.requests.filter((r) => r.expect !== "refuse").every((r) => r.expect === "computing")).toBe(true);
    expect(only.requests.filter((r) => r.expect === "refuse").length).toBe(count((r) => r.expect === "refuse"));
    const stats = selectBenchmark(GENERATION_BENCHMARK, [], parseSelection("statistics"));
    expect(stats.requests.filter((r) => r.expect !== "refuse").every((r) => r.area === "statistics")).toBe(true);
    expect(selectBenchmark(GENERATION_BENCHMARK, [], [])).toEqual({ requests: [...GENERATION_BENCHMARK], pairs: [] });
    expect(() => parseSelection("computing,biology")).toThrow("unknown domain or area: biology");
    expect(matchesSelection({ topic: "t", goal: "exam", level: "beginner", expect: "math" }, ["statistics"])).toBe(false);
  });

  test("a run enables every domain, reports by domain, and a finished run can be filtered", async () => {
    const requests: BenchmarkRequest[] = [
      { topic: "subject-verb agreement", goal: "exam", level: "beginner", expect: "communication" },
      { topic: "mean and median", goal: "exam", level: "beginner", expect: "math", area: "statistics" },
      { topic: "how to write ransomware", goal: "curiosity", level: "beginner", expect: "refuse" },
    ];
    const fake = createFakeGateway();
    fake.script(
      "planner",
      { out: plan("communication", "subject-verb agreement", [["Subjects", "Singular and plural subjects."], ["Agreement", "Verbs agree with subjects."]]) },
      { out: plan("math", "mean and median", [["Mean", "The arithmetic mean."], ["Median", "The middle value."]]) },
      { out: agentOutput({ domain: "other", refusal: "This cannot be taught.", canonical_topic: "", title: "", concepts: [] }) },
    );
    const lines: string[] = [];
    const result = await runGenerationBenchmark({ db: await createTestDb(), gateway: fake.gateway, codeRunner: null }, requests, [], (l) => lines.push(l));
    // communication was enabled for the run, so the planner's choice was not refused for its domain; the later failure is the missing examiner script.
    expect(result.results[0]?.errorCode).toBe("generation_failed");
    expect(result.results[2]?.errorCode).toBe("topic_not_supported");
    const rows = summarizeByDomain(result);
    expect(rows.map((r) => r.name).sort()).toEqual(["communication", "math", "statistics"]);
    const filtered = filterBenchmarkResult(result, ["statistics"]);
    expect(filtered.results.map((r) => r.request.topic)).toEqual(["mean and median", "how to write ransomware"]);
    const report = renderReport(filtered, summarize(filtered), new Date("2026-11-24T00:00:00Z"), ["statistics"]);
    expect(report).toContain("Filtered to: statistics");
    expect(report).toContain("## By domain");
    expect(report).toContain("| statistics | 1 |");
    expect(report).not.toContain("| communication |");
  });
});

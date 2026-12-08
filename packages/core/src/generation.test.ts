import { describe, expect, test } from "bun:test";
import { validateCurriculum } from "./curriculum";
import {
  assembleCurriculum,
  draftProblems,
  generatedSlug,
  normalizeTopic,
  OutlineSchema,
  outlineKept,
  topicKey,
  type PlannedConcept,
  type QuestionDraft,
} from "./generation";

const mc = (answer: string, extra: Partial<QuestionDraft> = {}): QuestionDraft => ({
  kind: "multiple_choice",
  prompt: "Which is right?",
  options: [
    { id: "a", text: "one" },
    { id: "b", text: "two" },
    { id: "c", text: "three" },
  ],
  answer,
  rubric: null,
  hints: ["Think.", "Think more.", "Almost there."],
  difficulty: 2,
  is_transfer: false,
  wrong_answer_misconceptions: [],
  run_code: "",
  ...extra,
});

const exact = (answer: string, extra: Partial<QuestionDraft> = {}): QuestionDraft => ({
  ...mc(answer),
  kind: "exact_value",
  options: [],
  ...extra,
});

describe("topic keys", () => {
  test("case, spacing and surrounding punctuation do not change the key", () => {
    expect(normalizeTopic("  Python   Loops?! ")).toBe("python loops");
    expect(topicKey("Python loops", "exam", "beginner")).toBe(topicKey("  python LOOPS. ", "exam", "beginner"));
    expect(topicKey("python loops", "exam", "beginner")).not.toBe(topicKey("python loops", "work", "beginner"));
  });

  test("slugs are readable, stable, and distinct where slugifying loses characters", () => {
    const c = generatedSlug("C", "class", "beginner");
    expect(c).toMatch(/^gen-c-class-beginner-[0-9a-f]{8}$/);
    expect(generatedSlug("C", "class", "beginner")).toBe(c);
    expect(generatedSlug("C++", "class", "beginner")).not.toBe(c);
  });
});

describe("draftProblems", () => {
  test("accepts well-formed questions", () => {
    expect(draftProblems(mc("b"), "programming")).toEqual([]);
    expect(draftProblems(exact("42"), "math")).toEqual([]);
  });

  test("rejects a multiple-choice key outside the options and duplicate options", () => {
    expect(draftProblems(mc("d"), "math")).toContain("answer is not one of the options");
    const dupes = mc("a", { options: [{ id: "a", text: "x" }, { id: "b", text: "X" }, { id: "c", text: "y" }] });
    expect(draftProblems(dupes, "math")).toContain("duplicate options");
  });

  test("a maths question can carry a hidden solution program, but not one that just prints the key", () => {
    const solve = "from fractions import Fraction\nprint(Fraction(16, 3))";
    expect(draftProblems(exact("5.33", { run_code: solve }), "math")).toEqual([]);
    expect(draftProblems(mc("b", { run_code: solve }), "math")).toEqual([]);
    expect(draftProblems(exact("5", { run_code: "print(5)" }), "math")).toContain("the solution program must compute the answer, not print it");
    expect(draftProblems(mc("b", { run_code: 'print("b")' }), "math")).toContain("the solution program must compute the answer, not print it");
  });

  test("rejects the structural defects seen in the benchmark review", () => {
    const skipped = mc("e", { options: [{ id: "a", text: "C" }, { id: "b", text: "O" }, { id: "c", text: "D" }, { id: "e", text: "E" }] });
    expect(draftProblems(skipped, "programming")).toContain("option ids must be a, b, c, d in order");
    expect(draftProblems(mc("b", { prompt: "if the element at code>mid</code> is less" }), "programming")).toContain("stray markup in the question");
    expect(draftProblems(exact("3", { prompt: "What fraction? Wait, enter the numerator." }), "math")).toContain("the prompt contains the writer's second thoughts");
    expect(draftProblems(mc("b", { prompt: "Which keeps `a < b` and `x[i]` valid?" }), "programming")).toEqual([]);
  });

  test("math exact answers must be plain numbers; any exact answer must be one token", () => {
    expect(draftProblems(exact("x=4"), "math")).toContain("a numeric exact answer must be a plain number");
    expect(draftProblems(exact("x=4"), "programming")).toEqual([]);
    expect(draftProblems(exact("two words"), "programming")).toContain("exact answer must be a single token");
  });

  test("a program to run must belong to a programming exact-value question and appear in its prompt", () => {
    const code = "print(2 + 3)";
    const shown = exact("5", { prompt: `What does this print?\n\n\`\`\`python\n${code}\n\`\`\``, run_code: code });
    expect(draftProblems(shown, "programming")).toEqual([]);
    expect(draftProblems({ ...shown, prompt: "What does it print?" }, "programming")).toContain("the program that is run must appear in the prompt");
    expect(draftProblems(shown, "other")).toContain("only programming and maths questions can be run");
    expect(draftProblems(mc("a", { run_code: code }), "programming")).toContain("only programming exact-value questions can be run");
  });

    test("free text needs a valid rubric", () => {
    expect(draftProblems({ ...mc(""), kind: "free_text", options: [] }, "math")).toContain("free text needs a rubric");
  });
});

describe("assembleCurriculum", () => {
  const concepts: PlannedConcept[] = [
    // Deliberately target-first to prove reordering.
    { key: "target", name: "Target", description: "The goal.", prerequisite_keys: ["base", "ghost", "target"], difficulty: 3, misconceptions: [{ key: "mix", description: "Mixes things up." }] },
    { key: "base", name: "Base", description: "The basics.", prerequisite_keys: [], difficulty: 1, misconceptions: [] },
  ];
  const questions = new Map<string, QuestionDraft[]>([
    ["base", [exact("1"), exact("2"), mc("a", { is_transfer: true })]],
    ["target", [mc("b", { wrong_answer_misconceptions: [{ answer: "a", misconception_key: "mix" }, { answer: "c", misconception_key: "nope" }] }), exact("7"), exact("8", { is_transfer: true })]],
  ]);
  const slug = generatedSlug("Thing", "exam", "beginner");
  const generation = { domain: "math" as const, topic: "thing", goal: "exam", level: "beginner" };
  const c = assembleCurriculum({ slug, title: "Thing", generation, concepts, questions });

  test("produces a valid curriculum with prerequisites first and namespaced ids", () => {
    expect(validateCurriculum(c)).toEqual([]);
    expect(c.status).toBe("generated");
    expect(c.generation).toEqual(generation);
    expect(c.concepts.map((k) => k.id)).toEqual([`${slug}--base`, `${slug}--target`]);
    // Unknown and self prerequisites are dropped.
    expect(c.concepts[1]?.prerequisite_concept_ids).toEqual([`${slug}--base`]);
    expect(c.questions.every((q) => q.id.startsWith(`${slug}--`) && q.source === "generated")).toBe(true);
    expect(new Set(c.questions.map((q) => q.variant_group)).size).toBe(c.questions.length);
  });

  test("wrong-answer links become indicators only for planned misconceptions", () => {
    expect(c.misconceptions).toEqual([
      { id: `${slug}--target--mis-mix`, concept_id: `${slug}--target`, description: "Mixes things up.", indicators: [`${slug}--target--q1: a`] },
    ]);
  });
});

describe("course outline (A-003b)", () => {
  const outline = { modules: [{ title: "Loops", topics: ["for", "while"] }, { title: "Functions", topics: [] }] };

  test("accepts the caps and refuses anything over them or empty", () => {
    expect(OutlineSchema.safeParse(outline).success).toBe(true);
    const modules = (n: number) => Array.from({ length: n }, (_, i) => ({ title: `M${String(i)}`, topics: [] }));
    expect(OutlineSchema.safeParse({ modules: modules(50) }).success).toBe(true);
    expect(OutlineSchema.safeParse({ modules: modules(51) }).success).toBe(false);
    expect(OutlineSchema.safeParse({ modules: [] }).success).toBe(false);
    expect(OutlineSchema.safeParse({ modules: [{ title: "x".repeat(121), topics: [] }] }).success).toBe(false);
    expect(OutlineSchema.safeParse({ modules: [{ title: "ok", topics: Array.from({ length: 101 }, () => "t") }] }).success).toBe(false);
    expect(OutlineSchema.safeParse({ modules: [{ title: "ok", topics: ["y".repeat(121)] }] }).success).toBe(false);
  });

  test("a plan keeps the outline when every module title appears in order, ignoring case and spacing", () => {
    expect(outlineKept(outline, ["Intro", " LOOPS ", "Recursion", "functions"])).toBe(true);
    expect(outlineKept(outline, ["Functions", "Loops"])).toBe(false);
    expect(outlineKept(outline, ["Loops"])).toBe(false);
  });
});

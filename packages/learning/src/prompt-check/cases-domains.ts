import type { z } from "zod";
import { ExaminerSchema, PlannerSchema, ROLES, TemplateAuthorSchema } from "../agents";
import { examinerPrompt, plannerPrompt, templateAuthorPrompt } from "../prompts";
import type { PromptCase } from "./cases";

type Contract<R> = { result: R; confidence: number };
const as = <R>(v: unknown): Contract<R> => v as Contract<R>;
type Plan = z.infer<typeof PlannerSchema>["result"];

/** Topic and the domain the planner must choose for it (E-016). */
const PLANNER_TOPICS = [
  { id: "planner-communication", topic: "subject-verb agreement in English", domain: "communication" },
  { id: "planner-computing", topic: "how networks and firewalls protect a computer", domain: "computing" },
  { id: "planner-social-studies", topic: "major ethnic groups and cultures of Nigeria", domain: "social_studies" },
  { id: "planner-statistics", topic: "variance and standard deviation of a dataset", domain: "math" },
] as const;

/** The plan a conforming planner gives for one of the topics above, for the fake dry run; undefined for any other request. */
export function domainPlannerOracle(userText: string): Plan | undefined {
  const entry = PLANNER_TOPICS.find((t) => userText.includes(t.topic));
  if (entry === undefined) return undefined;
  return {
    domain: entry.domain,
    refusal: "",
    canonical_topic: entry.topic,
    title: entry.topic,
    concepts: [
      { key: "basics", name: "Basics", description: "The terms a learner needs first.", prerequisite_keys: [], difficulty: 1, complexity: "normal", misconceptions: [] },
      { key: "applying", name: "Applying it", description: `Using ${entry.topic} on examples.`, prerequisite_keys: ["basics"], difficulty: 2, complexity: "normal", misconceptions: [{ key: "slip", description: "A common slip." }] },
    ],
  };
}

const plannerCase = (t: (typeof PLANNER_TOPICS)[number]): PromptCase => ({
  id: t.id,
  role: ROLES.planner,
  tier: "reasoning",
  prompt: plannerPrompt({ topic: t.topic, goal: "exam", level: "beginner" }),
  schema: PlannerSchema,
  check: (o) => {
    const out = as<Plan>(o).result;
    return [
      ...(out.domain !== t.domain ? [`domain was ${out.domain}, expected ${t.domain}`] : []),
      ...(out.refusal.trim() !== "" ? ["a teachable topic was refused"] : []),
      ...(out.concepts.length < 2 || out.concepts.length > 6 ? [`${String(out.concepts.length)} concepts (expected 2 to 6)`] : []),
    ];
  },
});

const concept = { key: "dispersion", name: "Dispersion", description: "How spread out a dataset is: range, variance and standard deviation." };

/** A statistics program may use the standard library and mpmath only; a program that reaches for SciPy cannot run here. */
const BANNED_IMPORT = /^\s*(import|from)\s+(scipy|numpy|pandas|sklearn)\b/m;

type Questions = z.infer<typeof ExaminerSchema>["result"]["questions"];
const questionProblems = (qs: Questions, rules: { factual: boolean }): string[] => {
  const problems: string[] = [];
  if (qs.length === 0) problems.push("no questions");
  for (const [i, x] of qs.entries()) {
    const n = `question ${String(i + 1)}`;
    if (x.prompt.trim() === "") problems.push(`${n} has no prompt`);
    if (x.kind === "multiple_choice" && !x.options.some((o) => o.id === x.answer)) problems.push(`${n}: the answer is not one of the options`);
    if (x.kind === "exact_value" && /\s/.test(x.answer.trim())) problems.push(`${n}: an exact answer must be one token`);
    if (rules.factual && x.run_code.trim() !== "") problems.push(`${n}: a descriptive question has a program to run`);
    if (!rules.factual && BANNED_IMPORT.test(x.run_code)) problems.push(`${n}: the program imports a library the sandbox does not have`);
    if (!rules.factual && x.kind === "exact_value" && !/^[+-]?(\d+\.?\d*|\.\d+)$/.test(x.answer.trim())) problems.push(`${n}: a statistics answer must be a plain number`);
  }
  return problems;
};

export const DOMAIN_CASES: PromptCase[] = [
  ...PLANNER_TOPICS.map(plannerCase),
  {
    id: "examiner-statistics",
    role: ROLES.examiner,
    tier: "standard",
    prompt: examinerPrompt({
      domain: "math",
      topic: "STA111 Descriptive Statistics",
      goal: "exam",
      level: "intermediate",
      concept,
      prerequisites: [],
      misconceptions: [{ key: "n-vs-n-1", description: "Divides by n for a sample." }],
      avoid: [],
    }),
    schema: ExaminerSchema,
    check: (o) => questionProblems(as<z.infer<typeof ExaminerSchema>["result"]>(o).result.questions, { factual: false }),
  },
  {
    id: "examiner-factual",
    role: ROLES.examiner,
    tier: "standard",
    prompt: examinerPrompt({
      domain: "computing",
      topic: "COS101 Introduction to Computing Sciences",
      goal: "exam",
      level: "beginner",
      concept: { key: "software", name: "Types of software", description: "System software manages the hardware; application software does a user's task." },
      prerequisites: [],
      misconceptions: [],
      avoid: [],
    }),
    schema: ExaminerSchema,
    check: (o) => questionProblems(as<z.infer<typeof ExaminerSchema>["result"]>(o).result.questions, { factual: true }),
  },
  {
    id: "template-author-statistics",
    role: ROLES.templateAuthor,
    tier: "standard",
    prompt: templateAuthorPrompt({
      domain: "math",
      topic: "STA111 Descriptive Statistics",
      goal: "exam",
      level: "intermediate",
      concept,
      misconceptions: [{ key: "n-vs-n-1", description: "Divides by n for a sample." }],
    }),
    schema: TemplateAuthorSchema,
    check: (o) => as<z.infer<typeof TemplateAuthorSchema>["result"]>(o).result.templates.flatMap((t) => (t.answer_expr.trim() === "" ? [`template ${t.id} has no answer expression`] : [])),
  },
];

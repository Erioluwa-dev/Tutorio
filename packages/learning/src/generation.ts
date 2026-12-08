import {
  assembleCurriculum,
  draftProblems,
  cPlatformProblems,
  courseIsC,
  DOMAINS,
  generatedSlug,
  gradeDeterministic,
  isFactual,
  isQuantitative,
  MAX_OUTLINE_MODULES,
  outlineKept,
  questionFromDraft,
  topicKey,
  SANDBOX_UNAVAILABLE_ERROR,
  validateCurriculum,
  type CodeLanguage,
  type Concept,
  type Curriculum,
  type Domain,
  type FactCard,
  type PlannedConcept,
  type Program,
  type Question,
  type QuestionDraft,
  type TaughtDomain,
  type TopicRequest,
} from "@tutorio/core";
import {
  addCurriculumAliases,
  appendQuestions,
  oldestCourseGenerationSince,
  reserveCourseGeneration,
  createCurriculumIfAbsent,
  findCurriculumSlugByAlias,
  getThinkingLevel,
  isUsableTemplateStatus,
  upsertTemplate,
} from "@tutorio/db";
import { tierForRole } from "./tier-routing";
import { capHardLabels, type PlannedTask } from "./complexity";
import { ExaminerSchema, PlannerSchema, ROLES, SolverSchema, TemplateAuthorSchema, type ExaminerOutput, type PlannerOutput } from "./agents";
import { leaksAnswer } from "./checks";
import { fail, ok, runAgent, type Env, type Scope } from "./env";
import { groundedQuestions } from "./grounded";
import type { CodeRunner, RunResult } from "./sandbox";
import { examinerPrompt, plannerPrompt, solverPrompt, templateAuthorPrompt } from "./prompts";
import { emitStage, type RunTrace } from "./run-trace";
import { templatedDrafts } from "./templates";
import type { Result } from "./types";

export interface GenerationLimits {
  /** Generation attempts per rolling 24 hours, including failures/refusals; known aliases are free. */
  perUserPerDay: number;
  /** Domains whose generated courses have been approved for students (D-8). */
  enabledDomains: readonly Domain[];
  /**
   * Model spend allowed to build one course, input and output tokens together. A typical 4-concept course uses
   * about 20 calls; these limits stop a course that keeps retrying, and the course then fails cleanly.
   */
  budget: { maxTokensPerCourse: number; maxCallsPerCourse: number };
}

/** Domains enabled in production: the new ones (communication, computing, social_studies) wait for their G-009 rows (D-25). */
export const PRODUCTION_DOMAINS: readonly Domain[] = ["programming", "math", "physics", "chemistry"];

/**
 * The domains pilots may add with `GENERATION_EXTRA_DOMAINS` (a comma list). Names are checked against `DOMAINS` and
 * anything else, including `other`, is ignored. The override is ignored altogether when `NODE_ENV` is `production`.
 */
export function extraDomainsFromEnv(env: Readonly<Record<string, string | undefined>> = process.env): Domain[] {
  if (env["NODE_ENV"] === "production") return [];
  const known = new Set<string>(DOMAINS.filter((d) => d !== "other"));
  const named = (env["GENERATION_EXTRA_DOMAINS"] ?? "").split(",").map((d) => d.trim().toLowerCase());
  return [...new Set(named.filter((d) => known.has(d)))] as Domain[];
}

/** The production domains plus any pilot extras (outside production only). */
export function enabledDomainsFor(env: Readonly<Record<string, string | undefined>> = process.env): readonly Domain[] {
  return [...new Set([...PRODUCTION_DOMAINS, ...extraDomainsFromEnv(env)])];
}

export const DEFAULT_GENERATION_LIMITS: GenerationLimits = {
  perUserPerDay: 5,
  // A getter, so the environment is read when a service is built (`{ ...DEFAULT_GENERATION_LIMITS }` evaluates it once).
  get enabledDomains() {
    return enabledDomainsFor();
  },
  budget: { maxTokensPerCourse: 250_000, maxCallsPerCourse: 40 },
};

/** What happened while building one course; reported through `onGenerationStats` for the benchmark (G-009). */
export interface GenerationStats {
  outcome: "reused" | "generated" | "refused" | "limited" | "failed";
  domain: Domain | null;
  canonicalTopic: string | null;
  concepts: number;
  examinerRounds: number;
  drafts: number;
  structuralRejects: number;
  duplicateRejects: number;
  solverChecked: number;
  solverAgreed: number;
  executed: number;
  executionAgreed: number;
  /** C drafts dropped because their output depends on the platform or on undefined behaviour, so running them proves nothing (E-018). */
  platformDependent: number;
  /** Factual domains: questions confirmed by a fact card (grounded), and ones the card did not confirm, which no student sees. */
  grounded: number;
  groundedUnconfirmed: number;
  /** Prompts whose key was confirmed by running their program, so reviewers can focus on solver-only keys. */
  executedPrompts: string[];
  conceptsFailed: number;
  /** Template path (maths): templates written, templates that passed the property checks, templates whose sample an independent solve confirmed. */
  templatesAuthored: number;
  templatesApproved: number;
  templatesConfirmed: number;
  tokens: number;
  calls: number;
  budgetStopped: boolean;
}

const emptyStats = (): GenerationStats => ({
  outcome: "failed",
  domain: null,
  canonicalTopic: null,
  concepts: 0,
  examinerRounds: 0,
  drafts: 0,
  structuralRejects: 0,
  duplicateRejects: 0,
  solverChecked: 0,
  solverAgreed: 0,
  executed: 0,
  executionAgreed: 0,
  platformDependent: 0,
  grounded: 0,
  groundedUnconfirmed: 0,
  executedPrompts: [],
  conceptsFailed: 0,
  templatesAuthored: 0,
  templatesApproved: 0,
  templatesConfirmed: 0,
  tokens: 0,
  calls: 0,
  budgetStopped: false,
});

const DAY_MS = 24 * 60 * 60 * 1000;
const MIN_CONCEPTS = 2;
const MAX_CONCEPTS = 6;
/** Verified questions a concept needs before students see it: enough practice for a retry, and a transfer item. */
const MIN_PRACTICE = 3;
const MIN_TRANSFER = 1;
const MAX_FREE_TEXT = 1;
const ROUNDS = 2;


/** Finds or builds the course for a topic request; returns its curriculum slug. */
export async function courseForTopic(
  env: Env,
  userId: string,
  request: TopicRequest,
  limits: GenerationLimits,
  onStats?: (stats: GenerationStats) => void,
  trace?: RunTrace,
  reservationKey?: string,
): Promise<Result<string>> {
  const stats = emptyStats();
  const result = await buildCourse(env, userId, request, limits, stats, trace, reservationKey);
  if (result.ok) {
    if (stats.outcome === "failed") stats.outcome = "reused";
  } else if (result.error.code === "topic_not_supported") stats.outcome = "refused";
  else if (result.error.code === "generation_limit") stats.outcome = "limited";
  onStats?.(stats);
  return result;
}

/**
 * The most concepts a plan may have. An outline asks for one concept per module, so the usual ceiling would refuse a
 * longer outline; but it is bounded by MAX_OUTLINE_MODULES so one outline cannot fan out into unbounded question writing.
 */
export function conceptCeiling(outline: TopicRequest["outline"]): number {
  return Math.max(MAX_CONCEPTS, Math.min(outline?.modules.length ?? 0, MAX_OUTLINE_MODULES));
}

/**
 * The text a course is keyed and slugged by. A course shaped by a student's outline is a different course from the
 * plain one for the same topic, so the outline's titles are part of the key; the same outline still finds its own course.
 */
function keyedTopic(topic: string, outline: TopicRequest["outline"]): string {
  if (outline === undefined) return topic;
  return `${topic}\n${outline.modules.map((m) => [m.title, ...m.topics].join("|")).join("\n")}`;
}

async function buildCourse(env: Env, userId: string, request: TopicRequest, limits: GenerationLimits, stats: GenerationStats, trace?: RunTrace, reservationKey?: string): Promise<Result<string>> {
  const requestKey = topicKey(keyedTopic(request.topic, request.outline), request.goal, request.level);
  const known = await findCurriculumSlugByAlias(env.db, requestKey);
  if (known !== null) return ok(known);

  const now = env.now();
  const since = new Date(now.getTime() - DAY_MS);
  if (!(await reserveCourseGeneration(env.db, userId, since, limits.perUserPerDay, now, reservationKey))) {
    const oldest = await oldestCourseGenerationSince(env.db, userId, since);
    return fail(
      "generation_limit",
      "course generation attempt limit reached for the last 24 hours",
      oldest === null ? undefined : { resetsAt: new Date(oldest.getTime() + DAY_MS).toISOString() },
    );
  }

  const spend = { tokens: 0, calls: 0, maxTokens: limits.budget.maxTokensPerCourse, maxCalls: limits.budget.maxCallsPerCourse };
  const scope: Scope = { userId, sessionId: null, budgetExceeded: false, spend, thinkingLevel: await getThinkingLevel(env.db, userId), ...(trace !== undefined && { trace }) };
  const planned = await runAgent(env, scope, {
    tier: "reasoning",
    role: ROLES.planner,
    ...plannerPrompt(request),
    schema: PlannerSchema,
    inputReference: "course-request",
  });
  if (planned === null) return fail("generation_failed", "the course could not be planned");
  const plan = planned.result;
  const domain = plan.domain;
  stats.domain = domain;
  stats.canonicalTopic = plan.canonical_topic;
  if (plan.refusal.trim() !== "" || domain === "other" || !limits.enabledDomains.includes(domain)) {
    return fail("topic_not_supported", plan.refusal.trim() === "" ? `${domain} topics are not available yet` : plan.refusal.trim(), { domain });
  }
  const concepts = cleanConcepts(plan);
  stats.concepts = concepts.length;
  const ceiling = conceptCeiling(request.outline);
  if (concepts.length < MIN_CONCEPTS || concepts.length > ceiling) return fail("generation_failed", "the course plan was not usable");
  // Checked before any question is written: a plan that dropped the student's structure is not worth building.
  if (request.outline !== undefined && !outlineKept(request.outline, concepts.map((c) => c.name))) {
    return fail("outline_not_kept", "the course plan did not keep the student's outline");
  }

  const canonical = plan.canonical_topic.trim() === "" ? request.topic : plan.canonical_topic;
  const canonicalKey = topicKey(keyedTopic(canonical, request.outline), request.goal, request.level);
  const existing = await findCurriculumSlugByAlias(env.db, canonicalKey);
  if (existing !== null) {
    const course = await env.curriculum(existing);
    if (course !== null) await addCurriculumAliases(env.db, course.id, [requestKey]);
    return ok(existing);
  }

  const context = { domain, topic: canonical, goal: request.goal, level: request.level };
  const perConcept = await Promise.all(concepts.map((c) => verifiedQuestions(env, scope, context, concepts, c, NEW_COURSE, stats)));
  stats.tokens = spend.tokens;
  stats.calls = spend.calls;
  stats.budgetStopped = scope.budgetExceeded;
  stats.conceptsFailed = perConcept.filter((qs) => qs === null).length;
  if (stats.conceptsFailed > 0) return fail("generation_failed", "not enough questions could be verified");

  const slug = generatedSlug(keyedTopic(canonical, request.outline), request.goal, request.level);
  const curriculum = assembleCurriculum({
    slug,
    title: plan.title.trim() === "" ? canonical : plan.title.trim(),
    generation: context,
    concepts,
    questions: new Map(concepts.map((c, i) => [c.key, perConcept[i] ?? []])),
  });
  if (validateCurriculum(curriculum).length > 0) return fail("generation_failed", "the generated course did not pass validation");

  // Another request may have stored the same course meanwhile; the first one stored wins either way.
  await createCurriculumIfAbsent(env.db, curriculum, userId);
  await addCurriculumAliases(env.db, curriculum.id, [requestKey, canonicalKey]);
  stats.outcome = "generated";
  return ok(slug);
}

/** Planner keys made safe and unique; empty or duplicate concepts dropped. */
function cleanConcepts(plan: PlannerOutput["result"]): PlannedTask[] {
  const kebab = (s: string): string =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40);
  const seen = new Set<string>();
  const renamed = new Map<string, string>();
  const out: PlannedTask[] = [];
  for (const c of plan.concepts) {
    const key = kebab(c.key) || kebab(c.name);
    if (key === "" || seen.has(key) || c.name.trim() === "" || c.description.trim() === "") continue;
    seen.add(key);
    renamed.set(c.key, key);
    const misKeys = new Set<string>();
    out.push({
      key,
      name: c.name.trim(),
      description: c.description.trim(),
      prerequisite_keys: c.prerequisite_keys,
      difficulty: c.difficulty,
      complexity: c.complexity,
      misconceptions: c.misconceptions.flatMap((m) => {
        const mk = kebab(m.key);
        if (mk === "" || misKeys.has(mk) || m.description.trim() === "") return [];
        misKeys.add(mk);
        return [{ key: mk, description: m.description.trim() }];
      }),
    });
  }
  return capHardLabels(out).map((c) => ({ ...c, prerequisite_keys: c.prerequisite_keys.map((k) => renamed.get(k) ?? kebab(k)) }));
}

export interface CourseContext {
  domain: TaughtDomain;
  topic: string;
  goal: string;
  level: string;
}

interface Rounds {
  rounds: number;
  enough: (kept: readonly QuestionDraft[]) => boolean;
  /** Prompts already in the course, so new drafts do not repeat them. */
  existing: readonly string[];
}

const NEW_COURSE: Rounds = {
  rounds: ROUNDS,
  enough: (kept) =>
    kept.filter((q) => !q.is_transfer && q.kind !== "free_text").length >= MIN_PRACTICE &&
    kept.filter((q) => q.is_transfer && q.kind !== "free_text").length >= MIN_TRANSFER,
  existing: [],
};

/**
 * Writes and verifies the first questions of one concept of a module's map (E-004): the examiner, template and solver
 * path of a new course, with its thresholds (3 practice, 1 transfer). Null when the concept cannot reach them.
 */
export function generateConceptQuestions(
  env: Env,
  scope: Scope,
  ctx: CourseContext,
  all: readonly PlannedConcept[],
  concept: PlannedConcept,
  /**
   * The module's fact cards (`fact_card.syllabus_code = "<INSTITUTION>:<CODE>"`). A factual concept that some card speaks
   * to is written from those cards through the grounded path (D-25); without cards it is examiner plus independent solve.
   */
  factCards: readonly FactCard[] = [],
  language?: "python" | "c" | "neutral",
): Promise<QuestionDraft[] | null> {
  return verifiedQuestions(env, scope, ctx, all, concept, NEW_COURSE, emptyStats(), factCards, language);
}

const WORD = /[a-z0-9]{4,}/g;

/** Cards that share words with a concept's name and description, best first, at most `limit`; none when nothing matches. */
export function cardsForConcept(cards: readonly FactCard[], concept: Pick<PlannedConcept, "name" | "description">, limit = 8): FactCard[] {
  const wanted = new Set(`${concept.name} ${concept.description}`.toLowerCase().match(WORD) ?? []);
  return cards
    .map((card) => ({ card, hits: new Set((card.text.toLowerCase().match(WORD) ?? []).filter((w) => wanted.has(w))).size }))
    .filter((c) => c.hits > 0)
    .sort((a, b) => b.hits - a.hits)
    .slice(0, limit)
    .map((c) => c.card);
}

/**
 * Examiner rounds for one concept. Each draft must pass structural checks and, if it has a key, agree with an
 * independent solve; hints that give the key away are removed. Null if the concept is still not `enough`.
 */
async function verifiedQuestions(
  env: Env,
  scope: Scope,
  ctx: CourseContext,
  all: readonly PlannedConcept[],
  concept: PlannedTask,
  plan: Rounds,
  stats: GenerationStats = emptyStats(),
  factCards: readonly FactCard[] = [],
  language?: "python" | "c" | "neutral",
): Promise<QuestionDraft[] | null> {
  const kept: QuestionDraft[] = [];
  const misKeys = new Map(concept.misconceptions.map((m) => [m.key, m.key]));
  const enough = (): boolean => plan.enough(kept);

  if (isQuantitative(ctx.domain)) {
    kept.push(...(await templatedQuestions(env, scope, ctx, ctx.domain, concept, plan, stats)));
  }
  if (isFactual(ctx.domain)) kept.push(...(await groundedPractice(env, scope, ctx, concept, plan, stats, factCards)));

  for (let round = 0; round < plan.rounds && !enough(); round++) {
    const out = await emitStage(
      scope.trace,
      "write_questions",
      0,
      () =>
        runAgent(env, scope, {
          tier: tierForRole(ROLES.examiner, concept.complexity) ?? "standard",
          role: ROLES.examiner,
          ...examinerPrompt({
            ...ctx,
            concept,
            prerequisites: concept.prerequisite_keys.flatMap((k) => all.filter((c) => c.key === k).map((c) => `${c.name}: ${c.description}`)),
            misconceptions: concept.misconceptions,
            avoid: [...plan.existing, ...kept.map((q) => q.prompt)],
            ...(language === undefined ? {} : { language }),
          }),
          schema: ExaminerSchema,
          inputReference: `course-concept:${concept.key}`,
        }),
      // Written, not yet checked: the later stages count what survives.
      (r) => ({ total: r?.result.questions.length ?? 0, passed: r?.result.questions.length ?? 0, ok: r !== null }),
    );
    stats.examinerRounds++;
    if (out === null) continue;
    stats.drafts += out.result.questions.length;
    const seenPrompts = new Set([...plan.existing, ...kept.map((q) => q.prompt)].map(normalizedPrompt));
    // A course taught in C has C programs only: a Python program would be run, and its key trusted, as the wrong language.
    const wanted = language ?? (courseIsC(ctx.topic) ? "c" : undefined);
    const wrongLanguage = (d: QuestionDraft): boolean => wanted !== undefined && d.run_code.trim() !== "" && runLanguage(d) !== (wanted === "neutral" ? "python" : wanted);
    const wellFormed = out.result.questions
      .map((q) => ({ ...toDraft(q, misKeys), ...(language === "neutral" ? { language_tag: "neutral" as const } : {}) }))
      .filter((d) => draftProblems(d, ctx.domain).length === 0 && !wrongLanguage(d));
    stats.structuralRejects += out.result.questions.length - wellFormed.length;
    const drafts = wellFormed
      .filter((d) => {
        const p = normalizedPrompt(d.prompt);
        if (seenPrompts.has(p)) return false;
        seenPrompts.add(p);
        return true;
      })
      .map(withoutLeakingHints);
    stats.duplicateRejects += wellFormed.length - drafts.length;

    const withKey = drafts.filter((d) => d.kind !== "free_text");
    // A C program whose output depends on the platform (sizeof long, char signedness, addresses, randomness) proves
    // nothing about what a student's machine prints, and a model's solve cannot do better: such a draft is dropped.
    const platformDependent = withKey.filter((d) => runLanguage(d) === "c" && d.run_code.trim() !== "" && cPlatformProblems(d.run_code).length > 0);
    const keyed = withKey.filter((d) => !platformDependent.includes(d));
    // Running a shown program is ground truth for a programming output question. A maths solution program is
    // written by the same model as the key, so it can share its mistake (the benchmark found wrong keys that
    // their own programs confirmed): maths answers must also survive an independent solve by another model.
    // A language the runner cannot run (no C toolchain here) is not run at all: its keys fall back to the solve.
    const runnable = keyed.filter((d) => d.run_code.trim() !== "" && canRun(env.codeRunner, runLanguage(d)));
    const run = await emitStage(
      runnable.length === 0 ? undefined : scope.trace,
      "sandbox_run",
      runnable.length,
      () => confirmedByRunning(env.codeRunner, runnable),
      (r) => ({ passed: r.confirmed.length }),
    );
    const executed = run.confirmed;
    // The sandbox failing to start says nothing about the program, so those drafts fall back to the solve too.
    const needsSolve = (d: QuestionDraft): boolean => isQuantitative(ctx.domain) || !runnable.includes(d) || run.unavailable.includes(d);
    const toSolve = keyed.filter(needsSolve);
    const agreed = await independentlySolved(env, scope, concept.key, toSolve);
    stats.executed += runnable.length - run.unavailable.length;
    stats.executionAgreed += executed.length;
    stats.platformDependent += platformDependent.length + run.unsafe.length;
    stats.executedPrompts.push(...executed.map((d) => d.prompt));
    stats.solverChecked += toSolve.length;
    stats.solverAgreed += agreed.length;
    for (const d of keyed.filter(
      (d) => (!runnable.includes(d) || run.unavailable.includes(d) || executed.includes(d)) && (!needsSolve(d) || agreed.includes(d)) && (language !== "neutral" || executed.includes(d)),
    )) {
      d.verification_tier = executed.includes(d) ? "computed" : "model_agreed";
      kept.push(d);
    }
    const freeText = language === "neutral" ? [] : drafts.filter((d) => d.kind === "free_text");
    const room = MAX_FREE_TEXT - kept.filter((q) => q.kind === "free_text").length;
    kept.push(...freeText.slice(0, Math.max(0, room)));
  }
  return enough() ? kept : null;
}

/**
 * Factual concepts with fact cards: questions written from the cards and confirmed against them (D-25). The cards' own
 * fact examiner writes practice questions only, so the transfer question and any shortfall come from the ordinary
 * examiner round that follows, whose keys must survive an independent solve. Cards no one has reviewed are not students'
 * business: a draft the cards do not confirm is counted and dropped, never stored.
 */
async function groundedPractice(
  env: Env,
  scope: Scope,
  ctx: CourseContext,
  concept: PlannedConcept,
  plan: Rounds,
  stats: GenerationStats,
  factCards: readonly FactCard[],
): Promise<QuestionDraft[]> {
  const cards = cardsForConcept(factCards, concept);
  const kept: QuestionDraft[] = [];
  if (cards.length === 0) return kept;
  for (let round = 0; round < ROUNDS && kept.length < MIN_PRACTICE; round++) {
    const batch = await groundedQuestions(env, scope, { subject: ctx.topic, level: ctx.level }, cards, [...plan.existing, ...kept.map((d) => d.prompt)]);
    stats.drafts += batch.kept.length + batch.review.length + batch.rejected;
    stats.structuralRejects += batch.rejected;
    stats.grounded += batch.kept.length;
    stats.groundedUnconfirmed += batch.review.length;
    kept.push(...batch.kept.map((g) => g.draft));
  }
  return kept;
}

/** Instances drawn from each template that an independent solver must reproduce before the template is trusted. */
const TEMPLATE_SAMPLE = 2;

/**
 * Maths questions whose keys are computed from model-written templates. The code-computed key cannot be wrong
 * arithmetic, but a template can still describe the wrong formula, so a sample of each template's instances must also
 * survive an independent solve by another model. Returns every instance of the templates that pass.
 */
async function templatedQuestions(
  env: Env,
  scope: Scope,
  ctx: CourseContext,
  domain: "math" | "physics" | "chemistry",
  concept: PlannedTask,
  plan: Rounds,
  stats: GenerationStats,
): Promise<QuestionDraft[]> {
  const out = await runAgent(env, scope, {
    tier: tierForRole(ROLES.templateAuthor, concept.complexity) ?? "standard",
    role: ROLES.templateAuthor,
    ...templateAuthorPrompt({ ...ctx, domain, concept, misconceptions: concept.misconceptions }),
    schema: TemplateAuthorSchema,
    inputReference: `course-concept:${concept.key}`,
  });
  if (out === null) return [];
  // The code recomputes every key from the template, so this stage counts templates whose recomputed keys held.
  const batch = await emitStage(
    scope.trace,
    "recompute",
    out.result.templates.length,
    () => Promise.resolve(templatedDrafts(out.result, new Set(concept.misconceptions.map((m) => m.key)), plan.existing.length, domain)),
    (b) => ({ passed: b.approved, total: b.authored }),
  );
  stats.templatesAuthored += batch.authored;
  stats.templatesApproved += batch.approved;

  const existing = new Set(plan.existing.map(normalizedPrompt));
  const fresh = batch.groups.map((g) => g.drafts.filter((d) => !existing.has(normalizedPrompt(d.prompt))));
  const sample = fresh.flatMap((drafts) => drafts.slice(0, TEMPLATE_SAMPLE));
  const agreed = new Set(await independentlySolved(env, scope, concept.key, sample));
  const kept: QuestionDraft[] = [];
  for (const [gi, drafts] of fresh.entries()) {
    const group = batch.groups[gi];
    if (group === undefined) continue;
    const sampled = drafts.slice(0, TEMPLATE_SAMPLE);
    if (sampled.length < TEMPLATE_SAMPLE || !sampled.every((d) => agreed.has(d))) continue;
    // Persist the approved body first: identical templates across courses share one row, and a retired
    // row drops the whole group so a bad template stops producing questions.
    const row = await upsertTemplate(env.db, group.template);
    if (!isUsableTemplateStatus(row.status)) continue;
    stats.templatesConfirmed++;
    kept.push(...drafts.map(withoutLeakingHints).map((d) => ({ ...d, template_id: row.id })));
  }
  return kept;
}

function normalizedPrompt(p: string): string {
  return p.toLowerCase().replace(/\s+/g, " ").trim();
}

function toDraft(q: ExaminerOutput["result"]["questions"][number], misKeys: ReadonlyMap<string, string>): QuestionDraft {
  const linked = (key: string): string | undefined => misKeys.get(key.trim().toLowerCase());
  return {
    kind: q.kind,
    prompt: q.prompt.trim(),
    options: q.kind === "multiple_choice" ? q.options.map((o) => ({ id: o.id.trim().toLowerCase(), text: o.text.trim() })) : [],
    answer: q.kind === "multiple_choice" ? q.answer.trim().toLowerCase() : q.run_language === "sql" ? q.answer : q.answer.trim(),
    rubric:
      q.kind === "free_text"
        ? {
            profile: "explain_concept",
            must_include: q.rubric_criteria.map((c) => ({ id: c.id.trim(), description: c.description.trim() })),
            common_mistakes: q.rubric_mistakes.map((m) => {
              const key = linked(m.misconception_key);
              return { id: m.id.trim(), description: m.description.trim(), ...(key !== undefined && { misconception_id: key }) };
            }),
            no_credit: q.rubric_no_credit.map((n) => n.trim()).filter((n) => n !== ""),
            partial_min: q.rubric_partial_min,
          }
        : null,
    hints: q.hints.map((h) => h.trim()).filter((h) => h !== "").slice(0, 3),
    difficulty: q.difficulty,
    is_transfer: q.is_transfer,
    wrong_answer_misconceptions: q.wrong_answer_misconceptions.flatMap((w) => {
      const key = linked(w.misconception_key);
      return key === undefined ? [] : [{ answer: w.answer.trim(), misconception_key: key }];
    }),
    run_code: q.run_code,
    run_language: q.run_language,
  };
}

/** A stand-in Question so the shared grading and leak checks apply to drafts exactly as to stored questions. */
function asQuestion(d: QuestionDraft): Question {
  return {
    id: "draft",
    concept_ids: ["draft"],
    variant_group: "draft",
    difficulty: d.difficulty,
    answer_type: d.kind,
    prompt: d.prompt,
    ...(d.run_language === "sql" && { language: "sql" as const }),
    ...(d.kind === "multiple_choice" && { options: d.options }),
    ...(d.kind !== "free_text" && { expected_answer: d.answer }),
    ...(d.rubric !== null && { rubric: d.rubric }),
    is_transfer: d.is_transfer,
    source: "generated",
  };
}

function withoutLeakingHints(d: QuestionDraft): QuestionDraft {
  const q = asQuestion(d);
  return { ...d, hints: d.hints.filter((h) => !leaksAnswer(q, h)) };
}

const runLanguage = (d: QuestionDraft): CodeLanguage => d.run_language ?? "python";

/** Whether the runner can run this language at all; a runner that does not say is taken to run Python only. */
const canRun = (runner: CodeRunner | null, language: CodeLanguage): boolean => runner !== null && (runner.supports?.(language) ?? language === "python");

/** The program to run for a draft: bare Python source (the original form), or an explicitly routed language. */
const programOf = (d: QuestionDraft): Program => runLanguage(d) === "python" ? d.run_code : { language: runLanguage(d), source: d.run_code };

interface RunOutcome {
  /** Drafts whose key is exactly what their program prints. */
  confirmed: QuestionDraft[];
  /** Drafts whose program could not be run because the sandbox was unavailable (not the program's fault). */
  unavailable: QuestionDraft[];
  /** C programs that ran but whose behaviour is undefined or implementation-defined (compiler warnings): no key. */
  unsafe: QuestionDraft[];
}

/** Programs needing an installed wheel must load wheels in the shared Pyodide runner. */
const needsWheels = (d: QuestionDraft): boolean => runLanguage(d) === "sql" || (runLanguage(d) === "python" && /^\s*(import|from)\s+(mpmath|sympy)\b/m.test(d.run_code));

async function runPrograms(runner: CodeRunner, drafts: readonly QuestionDraft[]): Promise<RunResult[]> {
  const results: (RunResult | undefined)[] = [];
  for (const wheels of [false, true]) {
    const group = drafts.flatMap((d, i) => (needsWheels(d) === wheels ? [i] : []));
    if (group.length === 0) continue;
    const groupDrafts = group.map((i) => drafts[i] as QuestionDraft);
    const ran = await runner.run(groupDrafts.map(programOf), wheels ? { sympy: groupDrafts.some((d) => runLanguage(d) === "python"), sqlite: groupDrafts.some((d) => runLanguage(d) === "sql") } : undefined);
    group.forEach((i, k) => {
      results[i] = ran[k];
    });
  }
  return drafts.map((_, i) => results[i] ?? { ok: false, error: SANDBOX_UNAVAILABLE_ERROR });
}

/**
 * Keeps only drafts whose key is exactly what their program prints when run in the sandbox. A C program must also
 * compile without the warnings that mark undefined or platform-dependent behaviour, and exit with status 0 (E-018).
 */
async function confirmedByRunning(runner: CodeRunner | null, drafts: QuestionDraft[]): Promise<RunOutcome> {
  const none: RunOutcome = { confirmed: [], unavailable: [], unsafe: [] };
  if (runner === null || drafts.length === 0) return none;
  const results = await runPrograms(runner, drafts);
  const out: RunOutcome = { confirmed: [], unavailable: [], unsafe: [] };
  drafts.forEach((d, i) => {
    const r = results[i];
    if (r === undefined || (!r.ok && r.error === SANDBOX_UNAVAILABLE_ERROR)) {
      out.unavailable.push(d);
      return;
    }
    if (!r.ok) return;
    if (runLanguage(d) === "c") {
      if ((r.warnings ?? []).length > 0) {
        out.unsafe.push(d);
        return;
      }
      if (r.exitCode !== undefined && r.exitCode !== 0) return;
    }
    const graded = gradeDeterministic(asQuestion(d), r.stdout);
    if (graded.kind === "graded" && graded.outcome === "correct") out.confirmed.push(d);
  });
  return out;
}

/** Keeps only drafts whose key matches an answer worked out by a separate call that never saw the keys. */
async function independentlySolved(env: Env, scope: Scope, conceptKey: string, drafts: QuestionDraft[]): Promise<QuestionDraft[]> {
  if (drafts.length === 0) return [];
  return emitStage(
    scope.trace,
    "independent_solve",
    drafts.length,
    async () => {
      const out = await runAgent(env, scope, {
        tier: "verifier",
        role: ROLES.solver,
        ...solverPrompt(drafts.map((d, i) => ({ number: i + 1, prompt: d.prompt, options: d.options }))),
        schema: SolverSchema,
        inputReference: `course-concept:${conceptKey}`,
      });
      if (out === null) return null;
      const answers = new Map(out.result.answers.map((a) => [a.number, a.answer]));
      return drafts.filter((d, i) => {
        const answer = answers.get(i + 1);
        if (answer === undefined || answer.trim().toUpperCase() === "UNSURE") return false;
        const graded = gradeDeterministic(asQuestion(d), answer);
        return graded.kind === "graded" && graded.outcome === "correct";
      });
    },
    (agreed) => ({ passed: agreed?.length ?? 0, ok: agreed !== null }),
  ).then((agreed) => agreed ?? []);
}

/** Questions one generated concept may grow to through top-ups, so a concept that keeps running dry has a bounded cost. */
export const MAX_QUESTIONS_PER_CONCEPT = 40;

/** The planner's view of a stored concept, recovered from its namespaced ids. */
function plannedFromStored(curriculum: Curriculum, concept: Concept): PlannedConcept {
  const prefix = `${curriculum.slug}--`;
  const misPrefix = `${concept.id}--mis-`;
  return {
    key: concept.id.slice(prefix.length),
    name: concept.name,
    description: concept.description,
    prerequisite_keys: concept.prerequisite_concept_ids.map((p) => p.slice(prefix.length)),
    difficulty: concept.difficulty,
    misconceptions: curriculum.misconceptions
      .filter((m) => m.concept_id === concept.id && m.id.startsWith(misPrefix))
      .map((m) => ({ key: m.id.slice(misPrefix.length), description: m.description })),
  };
}

/**
 * Writes and verifies more questions for a generated concept that has run out (G-008), with the same checks as
 * a new course. Returns how many were added; 0 for authored courses, a concept at its cap, or a failed round.
 */
export async function topUpConcept(env: Env, scope: Scope, curriculum: Curriculum, conceptId: string, language?: "python" | "c"): Promise<number> {
  const context = curriculum.generation;
  const stored = curriculum.concepts.find((c) => c.id === conceptId);
  if (curriculum.status !== "generated" || context === undefined || stored === undefined) return 0;
  const existing = curriculum.questions.filter((q) => q.concept_ids.includes(conceptId));
  const room = MAX_QUESTIONS_PER_CONCEPT - existing.length;
  if (room <= 0) return 0;

  const planned = curriculum.concepts.map((c) => plannedFromStored(curriculum, c));
  const concept = plannedFromStored(curriculum, stored);
  const generated: { draft: QuestionDraft; tag: "python" | "c" | "neutral" | undefined }[] = [];
  for (const tag of language === undefined ? [undefined] : [language, "neutral" as const]) {
    if (generated.length >= room) break;
    const drafts = await verifiedQuestions(env, scope, context, planned, concept, {
      rounds: 1,
      enough: (kept) => kept.length > 0,
      existing: [...existing, ...generated.map((q) => q.draft)].map((q) => q.prompt),
    }, emptyStats(), [], tag);
    if (drafts !== null) generated.push(...drafts.slice(0, room - generated.length).map((draft) => ({ draft, tag })));
  }
  if (generated.length === 0) return 0;
  const known = new Set(concept.misconceptions.map((m) => m.key));
  const questions = generated.map(({ draft, tag }) => ({
    ...questionFromDraft(draft, `${conceptId}--t-${env.newId()}`, conceptId, (key) => (known.has(key) ? `${conceptId}--mis-${key}` : undefined)),
    ...(tag === undefined ? {} : { language_tag: tag }),
  }));
  const added = await appendQuestions(env.db, curriculum.id, questions);
  env.forgetCurriculum(curriculum.slug);
  return added;
}

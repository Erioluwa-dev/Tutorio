import {
  assembleCurriculum,
  draftProblems,
  generatedSlug,
  gradeDeterministic,
  topicKey,
  validateCurriculum,
  type Domain,
  type PlannedConcept,
  type Question,
  type QuestionDraft,
  type TopicRequest,
} from "@tutorio/core";
import { addCurriculumAliases, countCurriculaCreatedBy, createCurriculumIfAbsent, findCurriculumSlugByAlias } from "@tutorio/db";
import { ExaminerSchema, PlannerSchema, ROLES, SolverSchema, type ExaminerOutput, type PlannerOutput } from "./agents";
import { leaksAnswer } from "./checks";
import { fail, ok, runAgent, type Env, type Scope } from "./env";
import { examinerPrompt, plannerPrompt, solverPrompt } from "./prompts";
import type { Result } from "./types";

export interface GenerationLimits {
  /** New courses one student may trigger per rolling 24 hours; reusing an existing course is free. */
  perUserPerDay: number;
  /** Domains whose generated courses have been approved for students (D-8). */
  enabledDomains: readonly Domain[];
}

export const DEFAULT_GENERATION_LIMITS: GenerationLimits = { perUserPerDay: 5, enabledDomains: ["programming", "math"] };

const DAY_MS = 24 * 60 * 60 * 1000;
const MIN_CONCEPTS = 2;
const MAX_CONCEPTS = 6;
/** Verified questions a concept needs before students see it: enough practice for a retry, and a transfer item. */
const MIN_PRACTICE = 3;
const MIN_TRANSFER = 1;
const MAX_FREE_TEXT = 1;
const ROUNDS = 2;

type Taught = "programming" | "math";

/** Finds or builds the course for a topic request; returns its curriculum slug. */
export async function courseForTopic(env: Env, userId: string, request: TopicRequest, limits: GenerationLimits): Promise<Result<string>> {
  const requestKey = topicKey(request.topic, request.goal, request.level);
  const known = await findCurriculumSlugByAlias(env.db, requestKey);
  if (known !== null) return ok(known);

  const since = new Date(env.now().getTime() - DAY_MS);
  if ((await countCurriculaCreatedBy(env.db, userId, since)) >= limits.perUserPerDay) {
    return fail("generation_limit", "daily limit for new courses reached");
  }

  const scope: Scope = { userId, sessionId: null, budgetExceeded: false };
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
  if (plan.refusal.trim() !== "" || domain === "other" || !limits.enabledDomains.includes(domain)) {
    return fail("topic_not_supported", plan.refusal.trim() === "" ? `${domain} topics are not available yet` : plan.refusal.trim());
  }
  const concepts = cleanConcepts(plan);
  if (concepts.length < MIN_CONCEPTS || concepts.length > MAX_CONCEPTS) return fail("generation_failed", "the course plan was not usable");

  const canonical = plan.canonical_topic.trim() === "" ? request.topic : plan.canonical_topic;
  const canonicalKey = topicKey(canonical, request.goal, request.level);
  const existing = await findCurriculumSlugByAlias(env.db, canonicalKey);
  if (existing !== null) {
    const course = await env.curriculum(existing);
    if (course !== null) await addCurriculumAliases(env.db, course.id, [requestKey]);
    return ok(existing);
  }

  const context = { domain, topic: canonical, goal: request.goal, level: request.level };
  const perConcept = await Promise.all(concepts.map((c) => verifiedQuestions(env, scope, context, concepts, c)));
  if (perConcept.some((qs) => qs === null)) return fail("generation_failed", "not enough questions could be verified");

  const slug = generatedSlug(canonical, request.goal, request.level);
  const curriculum = assembleCurriculum({
    slug,
    title: plan.title.trim() === "" ? canonical : plan.title.trim(),
    concepts,
    questions: new Map(concepts.map((c, i) => [c.key, perConcept[i] ?? []])),
  });
  if (validateCurriculum(curriculum).length > 0) return fail("generation_failed", "the generated course did not pass validation");

  // Another request may have stored the same course meanwhile; the first one stored wins either way.
  await createCurriculumIfAbsent(env.db, curriculum, userId);
  await addCurriculumAliases(env.db, curriculum.id, [requestKey, canonicalKey]);
  return ok(slug);
}

/** Planner keys made safe and unique; empty or duplicate concepts dropped. */
function cleanConcepts(plan: PlannerOutput["result"]): PlannedConcept[] {
  const kebab = (s: string): string =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40);
  const seen = new Set<string>();
  const renamed = new Map<string, string>();
  const out: PlannedConcept[] = [];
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
      misconceptions: c.misconceptions.flatMap((m) => {
        const mk = kebab(m.key);
        if (mk === "" || misKeys.has(mk) || m.description.trim() === "") return [];
        misKeys.add(mk);
        return [{ key: mk, description: m.description.trim() }];
      }),
    });
  }
  return out.map((c) => ({ ...c, prerequisite_keys: c.prerequisite_keys.map((k) => renamed.get(k) ?? kebab(k)) }));
}

interface CourseContext {
  domain: Taught;
  topic: string;
  goal: string;
  level: string;
}

/**
 * Up to two examiner rounds for one concept. Each draft must pass structural checks and, if it has a key,
 * agree with an independent solve; hints that give the key away are removed. Null if the concept stays thin.
 */
async function verifiedQuestions(
  env: Env,
  scope: Scope,
  ctx: CourseContext,
  all: readonly PlannedConcept[],
  concept: PlannedConcept,
): Promise<QuestionDraft[] | null> {
  const kept: QuestionDraft[] = [];
  const misKeys = new Map(concept.misconceptions.map((m) => [m.key, m.key]));
  const enough = (): boolean =>
    kept.filter((q) => !q.is_transfer && q.kind !== "free_text").length >= MIN_PRACTICE &&
    kept.filter((q) => q.is_transfer && q.kind !== "free_text").length >= MIN_TRANSFER;

  for (let round = 0; round < ROUNDS && !enough(); round++) {
    const out = await runAgent(env, scope, {
      tier: "standard",
      role: ROLES.examiner,
      ...examinerPrompt({
        ...ctx,
        concept,
        prerequisites: concept.prerequisite_keys.flatMap((k) => all.filter((c) => c.key === k).map((c) => `${c.name}: ${c.description}`)),
        misconceptions: concept.misconceptions,
        avoid: kept.map((q) => q.prompt),
      }),
      schema: ExaminerSchema,
      inputReference: `course-concept:${concept.key}`,
    });
    if (out === null) continue;
    const seenPrompts = new Set(kept.map((q) => normalizedPrompt(q.prompt)));
    const drafts = out.result.questions
      .map((q) => toDraft(q, misKeys))
      .filter((d) => draftProblems(d, ctx.domain).length === 0)
      .filter((d) => {
        const p = normalizedPrompt(d.prompt);
        if (seenPrompts.has(p)) return false;
        seenPrompts.add(p);
        return true;
      })
      .map(withoutLeakingHints);

    const keyed = drafts.filter((d) => d.kind !== "free_text");
    const agreed = await independentlySolved(env, scope, concept.key, keyed);
    kept.push(...agreed);
    const freeText = drafts.filter((d) => d.kind === "free_text");
    const room = MAX_FREE_TEXT - kept.filter((q) => q.kind === "free_text").length;
    kept.push(...freeText.slice(0, Math.max(0, room)));
  }
  return enough() ? kept : null;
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
    answer: q.kind === "multiple_choice" ? q.answer.trim().toLowerCase() : q.answer.trim(),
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
    ...(d.kind === "multiple_choice" && { options: d.options }),
    ...(d.kind !== "free_text" && { expected_answer: d.answer }),
    is_transfer: d.is_transfer,
    source: "generated",
  };
}

function withoutLeakingHints(d: QuestionDraft): QuestionDraft {
  if (d.kind === "free_text") return d;
  const q = asQuestion(d);
  return { ...d, hints: d.hints.filter((h) => !leaksAnswer(q, h)) };
}

/** Keeps only drafts whose key matches an answer worked out by a separate call that never saw the keys. */
async function independentlySolved(env: Env, scope: Scope, conceptKey: string, drafts: QuestionDraft[]): Promise<QuestionDraft[]> {
  if (drafts.length === 0) return [];
  const out = await runAgent(env, scope, {
    tier: "standard",
    role: ROLES.solver,
    ...solverPrompt(drafts.map((d, i) => ({ number: i + 1, prompt: d.prompt, options: d.options }))),
    schema: SolverSchema,
    inputReference: `course-concept:${conceptKey}`,
  });
  if (out === null) return [];
  const answers = new Map(out.result.answers.map((a) => [a.number, a.answer]));
  return drafts.filter((d, i) => {
    const answer = answers.get(i + 1);
    if (answer === undefined || answer.trim().toUpperCase() === "UNSURE") return false;
    const graded = gradeDeterministic(asQuestion(d), answer);
    return graded.kind === "graded" && graded.outcome === "correct";
  });
}

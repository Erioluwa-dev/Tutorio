import { z } from "zod";
import type { AnswerType, CodeLanguage, CompareRule, Concept, Curriculum, GenerationContext, MisconceptionType, Question, VerificationTier } from "./curriculum";
import { rubricProblems, type Rubric } from "./rubric";

// Open-topic courses (D-8): contracts shared by the generator, its verification and storage.

export const LEARNING_GOALS = ["exam", "class", "work", "curiosity"] as const;
export type LearningGoal = (typeof LEARNING_GOALS)[number];
export const LEVELS = ["beginner", "intermediate", "advanced"] as const;
export type Level = (typeof LEVELS)[number];
export const DOMAINS = ["programming", "math", "physics", "chemistry", "communication", "computing", "social_studies", "other"] as const;
export type Domain = (typeof DOMAINS)[number];

/** Domains the planner may classify a request into and a course may be taught in; every domain but `other`. */
export type TaughtDomain = Exclude<Domain, "other">;

/** Domains that stay disabled in production until their G-009 benchmark rows pass with human review (D-25). */
export const NEW_DOMAINS = ["communication", "computing", "social_studies"] as const satisfies readonly Domain[];

/** Domains whose answers are numbers that code can recompute, so keys come from computation and not from a model. */
export function isQuantitative(domain: Domain): domain is "math" | "physics" | "chemistry" {
  return domain === "math" || domain === "physics" || domain === "chemistry";
}

/**
 * Descriptive domains whose answers are what the course material says, not something code can recompute: questions are
 * multiple choice, short exact answers or free text, with no numeric-only rule and nothing to run.
 */
export function isFactual(domain: Domain): domain is "communication" | "computing" | "social_studies" {
  return domain === "communication" || domain === "computing" || domain === "social_studies";
}

/**
 * Whether a course topic is taught in C (LAG-CSC103 "Fundamentals of Programming (C)"): its code questions are C
 * programs, run by the C sandbox. A course taught in Python and C (CSC106) is deliberately not matched here.
 */
export function courseIsC(topic: string): boolean {
  return /\(C\)|\bC programming\b|\bin C\b|\bCSC103\b/i.test(topic);
}

const OUTLINE_TITLE = z.string().trim().min(1).max(120);

/**
 * A course outline the student pasted and confirmed (A-003b). The caps match the web parser's, so a client that skips the
 * parser still cannot send more than the parser would produce.
 */
/**
 * The most modules an outline may have to build a course from. Each module becomes a concept with its own question
 * writing, all on one job's credit hold, so the parse cap below (50, for materials) is too high for a build.
 */
export const MAX_OUTLINE_MODULES = 12;
/** The plain refusal for a longer outline, shared by the server check and the paste screen so they never disagree. */
export const OUTLINE_TOO_LONG_MESSAGE = `A new course can follow up to ${String(MAX_OUTLINE_MODULES)} modules. Trim your outline or split it into two courses.`;

export const OutlineSchema = z.object({
  modules: z.array(z.object({ title: OUTLINE_TITLE, topics: z.array(OUTLINE_TITLE).max(100) })).min(1).max(50),
});
export type CourseOutline = z.infer<typeof OutlineSchema>;

/** A short stable id for an outline's text, for keys that must differ per outline (for example a job's dedupe key). */
export function outlineFingerprint(outline: CourseOutline): string {
  return fnv1a(outline.modules.map((m) => [m.title, ...m.topics].join("|")).join("\n"));
}

const sameTitle = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Whether every outline module title appears among the planned concept names, in the outline's order (extra concepts may sit between). */
export function outlineKept(outline: CourseOutline, conceptNames: readonly string[]): boolean {
  let from = 0;
  for (const m of outline.modules) {
    const at = conceptNames.findIndex((name, i) => i >= from && sameTitle(name, m.title));
    if (at < 0) return false;
    from = at + 1;
  }
  return true;
}

export const TopicRequestSchema = z.object({
  topic: z.string().trim().min(2).max(200),
  goal: z.enum(LEARNING_GOALS),
  level: z.enum(LEVELS),
  /** Fixed planner input: the student's own modules and topics, kept in order. */
  outline: OutlineSchema.optional(),
});
export type TopicRequest = z.infer<typeof TopicRequestSchema>;

/** Case, spacing and surrounding punctuation never make two requests different courses. */
export function normalizeTopic(topic: string): string {
  return topic
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[\s.,;:!?"'`]+|[\s.,;:!?"'`]+$/g, "");
}

/** Reuse key for a request: the same normalized topic, goal and level share one course. */
export function topicKey(topic: string, goal: LearningGoal, level: Level): string {
  return `${normalizeTopic(topic)}|${goal}|${level}`;
}

/** 32-bit FNV-1a, enough to keep slugs distinct where slugifying loses characters ("c" vs "c++"). */
function fnv1a(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

export function generatedSlug(canonicalTopic: string, goal: LearningGoal, level: Level): string {
  const words = normalizeTopic(canonicalTopic)
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return `gen-${words === "" ? "topic" : words}-${goal}-${level}-${fnv1a(topicKey(canonicalTopic, goal, level))}`;
}

export interface PlannedMisconception {
  key: string;
  description: string;
}

export interface PlannedConcept {
  key: string;
  name: string;
  description: string;
  prerequisite_keys: string[];
  difficulty: number;
  misconceptions: PlannedMisconception[];
}

export interface QuestionDraft {
  kind: AnswerType;
  prompt: string;
  options: { id: string; text: string }[];
  /** Option id for multiple choice, the exact value otherwise; empty for free text. */
  answer: string;
  rubric: Rubric | null;
  hints: string[];
  difficulty: number;
  is_transfer: boolean;
  /** Wrong answers that are evidence of a planned misconception (by its key). */
  wrong_answer_misconceptions: { answer: string; misconception_key: string }[];
  /**
   * For a programming output question: the program whose printed output is the key, run in the sandbox to
   * verify it (G-010). Empty when the question is not verified by execution.
   */
  run_code: string;
  /** The language `run_code` is written in. Absent means Python. */
  run_language?: CodeLanguage;
  /** Set by the generation pass, never trusted from an Examiner, to let neutral pseudocode use a hidden reference. */
  language_tag?: "python" | "c" | "neutral";
  /**
   * Set by verification (never by the Examiner): `computed` when the key was confirmed by running code,
   * `model_agreed` when an independent solve agreed. Unset means unverified.
   */
  verification_tier?: VerificationTier;
  /** Set on drafts instantiated from a template, whose key is computed by code and compared with a tolerance. */
  grading?: CompareRule;
  /** Database id of the approved template row this draft was drawn from, if any. */
  template_id?: string;
  /** Per-instance parameter values used to render this draft, if recorded. */
  params?: Record<string, unknown>;
}

const squash = (s: string): string => s.replace(/\s+/g, " ").trim();

const NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)$/;
const PRINTS_A_LITERAL = /^\s*print\(\s*(["']?)[\w./-]*\1\s*\)\s*$/;
const OPTION_IDS = ["a", "b", "c", "d"];
// Leftovers seen in benchmark output: broken `<code>` tags and the model thinking aloud inside a prompt.
const STRAY_MARKUP = /<\/?code>|\bcode>/i;
const THINKING_ALOUD = /\b(wait|hmm|oops|actually)\s*[,.]/i;

/** Structural problems that disqualify a generated question before anyone tries to solve it. */
export function draftProblems(d: QuestionDraft, domain: Domain): string[] {
  const problems: string[] = [];
  if (d.prompt.trim() === "") problems.push("empty prompt");
  if (!Number.isInteger(d.difficulty) || d.difficulty < 1 || d.difficulty > 5) problems.push("difficulty out of range");
  if (d.hints.length < 1 || d.hints.length > 3 || d.hints.some((h) => h.trim() === "")) problems.push("needs 1-3 non-empty hints");
  if (d.run_code.trim() !== "") {
    if (d.run_language === "c" && domain !== "programming") problems.push("only programming questions can run C");
    else if ((d.run_language === "sql" || d.run_language === "javascript") && domain !== "programming") problems.push("only programming questions can run SQL or JavaScript");
    else if (domain === "programming") {
      if (d.kind !== "exact_value") problems.push("only programming exact-value questions can be run");
      // Neutral pseudocode is checked against a hidden, equivalent Python reference; language-specific code must be visible.
      else if (d.language_tag === "neutral" ? d.run_language !== "python" : !squash(d.prompt).includes(squash(d.run_code))) problems.push("the program that is run must appear in the prompt");
    } else if (isQuantitative(domain)) {
      // A hidden solution program recomputes the key. Printing a literal would "verify" any key, so it is refused.
      if (d.kind === "free_text") problems.push("only questions with a key can be computed");
      else if (PRINTS_A_LITERAL.test(d.run_code)) problems.push("the solution program must compute the answer, not print it");
    } else problems.push("only programming and maths questions can be run");
  }
  const visible = [d.prompt, ...d.options.map((o) => o.text)];
  if (visible.some((t) => STRAY_MARKUP.test(t))) problems.push("stray markup in the question");
  if (THINKING_ALOUD.test(d.prompt)) problems.push("the prompt contains the writer's second thoughts");
  if (d.kind === "multiple_choice") {
    const ids = d.options.map((o) => o.id);
    if (ids.some((id, i) => id !== OPTION_IDS[i])) problems.push("option ids must be a, b, c, d in order");
    const texts = d.options.map((o) => o.text.trim().toLowerCase());
    if (d.options.length < 3 || d.options.length > 4) problems.push("multiple choice needs 3-4 options");
    if (new Set(ids).size !== ids.length || new Set(texts).size !== texts.length) problems.push("duplicate options");
    if (!ids.includes(d.answer)) problems.push("answer is not one of the options");
  } else if (d.kind === "exact_value") {
    if (d.answer.trim() === "" || ((d.run_language ?? "python") !== "sql" && /\s/.test(d.answer.trim()))) problems.push("exact answer must be a single token");
    else if (d.run_language === "sql" && d.answer.length > 4000) problems.push("SQL result is too long to enter");
    else if (isQuantitative(domain) && !NUMBER.test(d.answer.trim())) problems.push("a numeric exact answer must be a plain number");
  } else {
    if (d.rubric === null) problems.push("free text needs a rubric");
    else problems.push(...rubricProblems(d.rubric));
  }
  return problems;
}

export interface GeneratedCourse {
  slug: string;
  title: string;
  generation: GenerationContext;
  /** Prerequisites first; the last concept is the target. */
  concepts: PlannedConcept[];
  questions: ReadonlyMap<string, readonly QuestionDraft[]>;
}

/** Concepts reordered so every prerequisite comes first; unknown and self prerequisites are dropped. */
function prerequisitesFirst(concepts: PlannedConcept[]): PlannedConcept[] {
  const keys = new Set(concepts.map((c) => c.key));
  const cleaned = concepts.map((c) => ({ ...c, prerequisite_keys: [...new Set(c.prerequisite_keys)].filter((k) => keys.has(k) && k !== c.key) }));
  const done = new Set<string>();
  const out: PlannedConcept[] = [];
  let progressed = true;
  while (out.length < cleaned.length && progressed) {
    progressed = false;
    for (const c of cleaned) {
      if (!done.has(c.key) && c.prerequisite_keys.every((p) => done.has(p))) {
        out.push(c);
        done.add(c.key);
        progressed = true;
      }
    }
  }
  // A cycle leaves concepts unplaced; keep them so validateCurriculum reports it instead of hiding it.
  return [...out, ...cleaned.filter((c) => !done.has(c.key))];
}

/**
 * A stored question from a verified draft. Every generated question is its own variant group: no two are
 * rewordings of each other. Rubric mistakes keep a misconception link only if `misconceptionId` resolves it.
 */
export function questionFromDraft(
  d: QuestionDraft,
  id: string,
  conceptId: string,
  misconceptionId: (key: string) => string | undefined,
): Question {
  const rubric =
    d.rubric === null
      ? undefined
      : {
          ...d.rubric,
          common_mistakes: d.rubric.common_mistakes.map(({ misconception_id, ...m }) => {
            const linked = misconception_id === undefined ? undefined : misconceptionId(misconception_id);
            return linked === undefined ? m : { ...m, misconception_id: linked };
          }),
        };
  return {
    id,
    concept_ids: [conceptId],
    variant_group: id,
    difficulty: d.difficulty,
    answer_type: d.kind,
    prompt: d.prompt,
    ...(d.kind === "multiple_choice" && { options: d.options }),
    ...(d.kind !== "free_text" && { expected_answer: d.run_language === "sql" ? d.answer : d.answer.trim() }),
    ...(d.run_language === "sql" && { language: "sql" as const }),
    ...(rubric !== undefined && { rubric }),
    authored_hints: d.hints,
    is_transfer: d.is_transfer,
    source: "generated",
    ...(d.verification_tier !== undefined && { verification_tier: d.verification_tier }),
    ...(d.grading !== undefined && { grading: d.grading }),
    ...(d.template_id !== undefined && { template_id: d.template_id }),
    ...(d.params !== undefined && { params: d.params }),
  };
}

/** Builds an ordinary curriculum from a generated course, with ids namespaced by the course slug. */
export function assembleCurriculum(course: GeneratedCourse): Curriculum {
  const curriculumId = `cur-${course.slug}`;
  const conceptId = (key: string): string => `${course.slug}--${key}`;
  const misconceptionId = (concept: string, key: string): string => `${course.slug}--${concept}--mis-${key}`;
  const ordered = prerequisitesFirst(course.concepts);

  const concepts: Concept[] = ordered.map((c) => ({
    id: conceptId(c.key),
    curriculum_id: curriculumId,
    name: c.name,
    description: c.description,
    prerequisite_concept_ids: c.prerequisite_keys.map(conceptId),
    difficulty: Math.min(5, Math.max(1, Math.round(c.difficulty))),
  }));

  const questions: Question[] = [];
  const indicators = new Map<string, string[]>();
  for (const c of ordered) {
    const known = new Set(c.misconceptions.map((m) => m.key));
    (course.questions.get(c.key) ?? []).forEach((d, i) => {
      const id = `${conceptId(c.key)}--q${String(i + 1)}`;
      for (const w of d.wrong_answer_misconceptions) {
        if (!known.has(w.misconception_key) || w.answer.trim() === "" || w.answer === d.answer) continue;
        const mid = misconceptionId(c.key, w.misconception_key);
        indicators.set(mid, [...(indicators.get(mid) ?? []), `${id}: ${w.answer.trim()}`]);
      }
      questions.push(questionFromDraft(d, id, conceptId(c.key), (key) => (known.has(key) ? misconceptionId(c.key, key) : undefined)));
    });
  }

  const misconceptions: MisconceptionType[] = ordered.flatMap((c) =>
    c.misconceptions.map((m) => {
      const id = misconceptionId(c.key, m.key);
      return { id, concept_id: conceptId(c.key), description: m.description, indicators: indicators.get(id) ?? [] };
    }),
  );

  return {
    id: curriculumId,
    slug: course.slug,
    title: course.title,
    version: "1",
    status: "generated",
    generation: course.generation,
    concepts,
    questions,
    misconceptions,
  };
}

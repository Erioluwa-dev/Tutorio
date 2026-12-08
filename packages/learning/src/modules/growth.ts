import type { parseThinkingLevel } from "@tutorio/ai";
import { assembleCurriculum, validateCurriculum, type Domain } from "@tutorio/core";
import { appendModuleConcepts, getModuleCurriculum, type Db, type ModuleRow } from "@tutorio/db";
import { CLUSTER_PASSAGE_CHARS, MAX_CLUSTER_PASSAGES } from "../drops/analyse";
import { runAgent, type Env, type Scope } from "../env";
import { DEFAULT_GENERATION_LIMITS } from "../generation";
import { MODULE_PLANNER_ROLE, ModulePlannerSchema } from "./agents";
import { customModuleSlug, plannedFromCurriculum } from "./planned";
import { MAX_MODULE_CONCEPTS, validateGrowthPlan } from "./plan";
import { moduleGrowthPrompt } from "./prompts";

/** One call, one retry at most (E-004): growth is a small extra, never worth a long spend. */
export const GROWTH_BUDGET = { maxCalls: 2, maxTokens: 60_000 } as const;

const STRUCTURAL = new Set(["unknown_prerequisite", "prerequisite_cycle", "unknown_concept_in_misconception", "unknown_concept_in_question"]);

/**
 * Grows a student's own module map with the topics a class taught that it does not cover (CD-008, D-43). Code validates
 * what the planner says (D-5). Returns how many concepts were added; 0 when growth is not possible, not needed, or fails,
 * so a refused or failed call never fails the analysis. Never call it for a shared module (D-40).
 */
export async function growCustomModule(
  env: Env,
  db: Db,
  args: { mod: ModuleRow; userId: string; unmatched: readonly string[]; thinkingLevel: ReturnType<typeof parseThinkingLevel> },
): Promise<number> {
  const { mod, userId } = args;
  if (mod.ownerUserId !== userId) return 0;
  // The same gate as building a map (E-016): a subject nobody teaches yet gets no concepts.
  const enabled: readonly Domain[] = DEFAULT_GENERATION_LIMITS.enabledDomains;
  if (mod.domain === "other" || !enabled.some((d) => d === mod.domain)) return 0;
  const domain = enabled.find((d) => d === mod.domain);
  if (domain === undefined || domain === "other") return 0;

  const link = await getModuleCurriculum(db, mod.id);
  if (link !== null) env.forgetCurriculum(link.slug);
  const current = link === null ? null : await env.curriculum(link.slug);
  if (link !== null && current === null) return 0;
  const slug = link?.slug ?? customModuleSlug(mod.id);
  const existing = current === null ? [] : current.concepts.map((c) => plannedFromCurriculum(current, c));
  const room = MAX_MODULE_CONCEPTS - existing.length;
  if (room <= 0 || args.unmatched.length === 0) return 0;

  const prompt = moduleGrowthPrompt({
    code: mod.code,
    title: mod.title,
    level: mod.level,
    topics: mod.topics,
    existing: existing.map((c) => `${c.key}: ${c.name} - ${c.description}`),
    passages: args.unmatched.slice(0, MAX_CLUSTER_PASSAGES).map((t) => t.slice(0, CLUSTER_PASSAGE_CHARS)),
  });
  const scope: Scope = {
    userId,
    sessionId: null,
    budgetExceeded: false,
    thinkingLevel: args.thinkingLevel,
    spend: { tokens: 0, calls: 0, maxTokens: GROWTH_BUDGET.maxTokens, maxCalls: GROWTH_BUDGET.maxCalls },
  };
  const out = await runAgent(env, scope, {
    tier: "reasoning",
    role: MODULE_PLANNER_ROLE,
    ...prompt,
    schema: ModulePlannerSchema,
    inputReference: `module:${mod.id}`,
    // The reply restates the student's own words; only the run and its confidence are kept.
    recordOutput: false,
  });
  if (out === null) return 0;
  const plan = validateGrowthPlan(out.result, new Set(existing.map((c) => c.key)), room);
  if (!plan.ok || plan.concepts.length === 0) return 0;

  const curriculum = assembleCurriculum({
    slug,
    title: current?.title ?? `${mod.code} ${mod.title}`,
    generation: current?.generation ?? { domain, topic: `${mod.code} ${mod.title}`, goal: "exam", level: "intermediate" },
    concepts: [...existing, ...plan.concepts],
    questions: new Map(),
  });
  if (validateCurriculum(curriculum).some((e) => STRUCTURAL.has(e.code))) return 0;
  const added = await appendModuleConcepts(db, {
    moduleId: mod.id,
    ownerUserId: userId,
    curriculum,
    newConceptIds: new Set(plan.concepts.map((c) => `${slug}--${c.key}`)),
    builtFrom: { outline: false, syllabusFiles: 0, notesFiles: 0 },
  });
  env.forgetCurriculum(slug);
  return added.length;
}

import { parseThinkingLevel } from "@tutorio/ai";
import {
  assembleCurriculum,
  isFactual,
  questionFromDraft,
  validateCurriculum,
  type Concept,
  type Curriculum,
  type Domain,
  type FactCard,
  type PlannedConcept,
} from "@tutorio/core";
import {
  appendQuestions,
  beginConceptGeneration,
  countReadyModuleUploads,
  getConceptGeneration,
  getModule,
  getModuleCurriculum,
  appendJobEvent,
  listEnrolledUploaders,
  listFactCardsBySyllabus,
  listModuleLanguages,
  listModuleUploadText,
  listUnanalysedReadyDrops,
  finishConceptGeneration,
  storeModuleMap,
  type ModuleRow,
  getOverlayConcept,
} from "@tutorio/db";
import { runAgent, type Scope } from "../env";
import { DEFAULT_GENERATION_LIMITS, generateConceptQuestions } from "../generation";
import type { JobHandler } from "../jobs/runner";
import type { MaterialsService } from "../materials";
import { ModulePlannerSchema, MODULE_PLANNER_ROLE } from "./agents";
import { JOB_BUILD_MAP, JOB_GENERATE_CONCEPT, JOB_MAP_CHUNKS, moduleEnv, type ModuleServiceOptions } from "./env";
import { JOB_DROP_ANALYSE } from "../drops/jobs";
import { createModuleLinkHandler, enqueueModuleLinkJobs, JOB_LINK_MODULES } from "./links";
import { validateModulePlan, type ModulePlan } from "./plan";
import { modulePlannerPrompt } from "./prompts";

/** Budgets (E-004): the planner gets two calls (one retry), each concept ten calls. */
export const PLANNER_BUDGET = { maxCalls: 2, maxTokens: 120_000 } as const;
export const CONCEPT_BUDGET = { maxCalls: 10, maxTokens: 60_000 } as const;
/** Characters of the student's files that reach the planner. */
export const PLANNER_TEXT_CHARS = 20_000;
/** A failed concept is tried again after an hour, at most three times in all. */
export const CONCEPT_RETRY_MS = 60 * 60_000;
export const CONCEPT_MAX_ATTEMPTS = 3;

export type MapRefusal = { code: "domain_unavailable"; message: string } | { code: "no_outline"; message: string };
export const DOMAIN_UNAVAILABLE = "Courses in this subject aren't available yet";
export const NO_OUTLINE = "This course has no outline yet; upload one to build its map";

/** Why a module cannot get a map, decided without any model call. Null when it can. */
export async function mapRefusal(opts: ModuleServiceOptions, mod: ModuleRow, userId: string): Promise<MapRefusal | null> {
  const enabled: readonly Domain[] = opts.generation?.enabledDomains ?? DEFAULT_GENERATION_LIMITS.enabledDomains;
  if (!enabled.includes(mod.domain as Domain) || mod.domain === "other") return { code: "domain_unavailable", message: DOMAIN_UNAVAILABLE };
  if (mod.topics.length === 0 && (await countReadyModuleUploads(opts.db, userId, mod.id, ["syllabus", "notes", "past_paper"])) === 0) {
    return { code: "no_outline", message: NO_OUTLINE };
  }
  return null;
}

export const moduleSlug = (mod: Pick<ModuleRow, "institution" | "code">): string =>
  `mod-${mod.institution}-${mod.code}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

/** The planner's view of a stored concept, recovered from its namespaced ids. */
export function plannedFromCurriculum(curriculum: Curriculum, concept: Concept): PlannedConcept {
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

/** Structural problems only: a map has no questions yet, so the question rules do not apply. */
const STRUCTURAL = new Set(["unknown_prerequisite", "prerequisite_cycle", "unknown_concept_in_misconception", "unknown_concept_in_question"]);

export function createModuleJobHandlers(opts: ModuleServiceOptions & { materials: Pick<MaterialsService, "mapModuleChunks"> }): Record<string, JobHandler> {
  const { db } = opts;
  const env = moduleEnv(opts);

  const buildMap: JobHandler = async (job, ctx) => {
    const moduleId = typeof job.payload["moduleId"] === "string" ? job.payload["moduleId"] : "";
    const userId = job.userId;
    const mod = await getModule(db, moduleId);
    if (mod === null || userId === null) return { ok: false, code: "not_found", retry: false };
    if ((await getModuleCurriculum(db, moduleId)) !== null) return { ok: true, result: { already: true } };
    const refusal = await mapRefusal(opts, mod, userId);
    if (refusal !== null) return { ok: false, code: refusal.code, retry: false };

    const syllabus = await listModuleUploadText(db, userId, moduleId, ["syllabus"], PLANNER_TEXT_CHARS);
    const syllabusFiles = await countReadyModuleUploads(db, userId, moduleId, ["syllabus"]);
    const useNotes = mod.topics.length === 0 && syllabus === "";
    const notes = useNotes ? await listModuleUploadText(db, userId, moduleId, ["notes", "past_paper"], PLANNER_TEXT_CHARS) : "";
    const notesFiles = useNotes ? await countReadyModuleUploads(db, userId, moduleId, ["notes", "past_paper"]) : 0;
    const prompt = modulePlannerPrompt({ code: mod.code, title: mod.title, level: mod.level, units: mod.units, topics: mod.topics, syllabus, notes });

    const scope: Scope = {
      userId,
      sessionId: null,
      budgetExceeded: false,
      thinkingLevel: parseThinkingLevel(job.payload["thinkingLevel"]),
      spend: { tokens: 0, calls: 0, maxTokens: PLANNER_BUDGET.maxTokens, maxCalls: PLANNER_BUDGET.maxCalls },
    };
    let plan: ModulePlan = { ok: false, code: "too_few_concepts" };
    for (let attempt = 0; attempt < PLANNER_BUDGET.maxCalls; attempt++) {
      const out = await runAgent(env, scope, {
        tier: "reasoning",
        role: MODULE_PLANNER_ROLE,
        ...prompt,
        schema: ModulePlannerSchema,
        inputReference: `module:${moduleId}`,
      });
      if (out === null) continue;
      plan = validateModulePlan(out.result, mod.topics.length);
      if (plan.ok || plan.code === "refused") break;
    }
    if (!plan.ok) return { ok: false, code: "map_failed", retry: false };

    const slug = moduleSlug(mod);
    const curriculum = assembleCurriculum({
      slug,
      title: `${mod.code} ${mod.title}`,
      generation: { domain: mod.domain as Exclude<Domain, "other">, topic: `${mod.code} ${mod.title}`, goal: "exam", level: "intermediate" },
      concepts: plan.concepts,
      questions: new Map(),
    });
    if (validateCurriculum(curriculum).some((e) => STRUCTURAL.has(e.code))) return { ok: false, code: "map_failed", retry: false };

    const outlineTopics = new Map(plan.concepts.map((c) => [`${slug}--${c.key}`, plan.outlineTopics.get(c.key) ?? null] as const));
    const stored = await storeModuleMap(db, {
      moduleId,
      curriculum,
      builtBy: userId,
      builtFrom: { outline: mod.topics.length > 0, syllabusFiles, notesFiles },
      outlineTopics,
    });
    if (!stored) return { ok: true, result: { already: true } };

    // The periodic sweep can recover an enqueue interrupted after the map committed.
    await enqueueModuleLinkJobs(db, ctx.now(), moduleId).catch(() => 0);

    // Files uploaded before the map existed get mapped now, one job per student.
    for (const student of await listEnrolledUploaders(db, moduleId)) {
      await ctx.enqueue({ kind: JOB_MAP_CHUNKS, dedupeKey: `${student}:${moduleId}`, payload: { moduleId }, userId: student });
    }
    return { ok: true, result: { concepts: curriculum.concepts.length } };
  };

  const generateConcept: JobHandler = async (job) => {
    const payloadModuleId = typeof job.payload["moduleId"] === "string" ? job.payload["moduleId"] : "";
    const conceptId = typeof job.payload["conceptId"] === "string" ? job.payload["conceptId"] : "";
    const userId = job.userId;
    if (userId === null) return { ok: false, code: "not_found", retry: false };
    // A student's accepted extra topic lives in their private overlay curriculum, not the shared module map (D-42).
    // The owner check is in the lookup: another student's job for the same concept finds nothing and fails below.
    const overlay = await getOverlayConcept(db, userId, conceptId);
    const link = overlay === null ? await getModuleCurriculum(db, payloadModuleId) : { slug: overlay.curriculumSlug };
    const moduleId = overlay?.moduleId ?? payloadModuleId;
    if (link === null) return { ok: false, code: "not_found", retry: false };
    const state = await getConceptGeneration(db, conceptId);
    if (state === null) return { ok: false, code: "not_found", retry: false };

    env.forgetCurriculum(link.slug);
    const curriculum = await env.curriculum(link.slug);
    const stored = curriculum?.concepts.find((c) => c.id === conceptId);
    if (curriculum === null || stored === undefined || curriculum.generation === undefined) return { ok: false, code: "not_found", retry: false };
    // Checked after the concept is known to belong to this curriculum, so a ready concept of someone else's overlay is not_found, not "already".
    if (state.status === "ready") return { ok: true, result: { already: true } };

    await beginConceptGeneration(db, conceptId, opts.now());
    const scope: Scope = {
      userId,
      sessionId: null,
      budgetExceeded: false,
      thinkingLevel: parseThinkingLevel(job.payload["thinkingLevel"]),
      spend: { tokens: 0, calls: 0, maxTokens: CONCEPT_BUDGET.maxTokens, maxCalls: CONCEPT_BUDGET.maxCalls },
      // Counts only, written for the job's owner so the page can show each step (A-001).
      trace: {
        emit: async (event) => {
          await appendJobEvent(db, userId, job.id, event);
        },
        now: opts.now,
        newId: env.newId,
        // A lost progress row never fails generation, but it is reported (ids and the error's name only).
        onError: (error) => {
          env.onTelemetryError?.({ role: "job_event", traceId: job.id, error: error instanceof Error ? error.name : "unknown" });
        },
      },
    };
    const planned = curriculum.concepts.map((c) => plannedFromCurriculum(curriculum, c));
    // Factual domains are written from the module's fact cards when it has any (D-25); others use examiner plus solve.
    const cardModule = isFactual(curriculum.generation.domain) ? await getModule(db, moduleId) : null;
    const factCards: FactCard[] =
      cardModule === null
        ? []
        : (await listFactCardsBySyllabus(db, `${cardModule.institution}:${cardModule.code}`)).map((c) => ({
            id: c.id,
            syllabus_code: c.syllabusCode,
            subject: c.subject,
            text: c.text,
            version: c.version,
          }));
    const offeredLanguages = await listModuleLanguages(db, moduleId);
    const targets: ("python" | "c" | "neutral" | undefined)[] = offeredLanguages.length > 1 ? ["python", "c", "neutral"] : [undefined];
    const generated: { draft: import("@tutorio/core").QuestionDraft; tag: "python" | "c" | "neutral" | undefined }[] = [];
    for (const language of targets) {
      const drafts = await generateConceptQuestions(env, scope, curriculum.generation, planned, plannedFromCurriculum(curriculum, stored), factCards, language);
      if (drafts === null) continue;
      generated.push(...drafts.map((draft) => ({ draft, tag: language })));
    }
    if (generated.length === 0 || (offeredLanguages.length > 1 && !(["python", "c", "neutral"] as const).every((tag) => generated.some((q) => q.tag === tag)))) {
      await finishConceptGeneration(db, conceptId, "failed", opts.now());
      return { ok: false, code: "concept_failed", retry: false };
    }
    const known = new Set(plannedFromCurriculum(curriculum, stored).misconceptions.map((m) => m.key));
    const start = curriculum.questions.filter((q) => q.concept_ids.includes(conceptId)).length;
    const questions = generated.map(({ draft, tag }, i) => ({
      ...questionFromDraft(draft, `${conceptId}--q${String(start + i + 1)}`, conceptId, (key) => (known.has(key) ? `${conceptId}--mis-${key}` : undefined)),
      ...(tag === undefined ? {} : { language_tag: tag }),
    }));
    const added = await appendQuestions(db, curriculum.id, questions);
    await finishConceptGeneration(db, conceptId, "ready", opts.now());
    env.forgetCurriculum(link.slug);
    return { ok: true, result: { questions: added } };
  };

  const mapChunks: JobHandler = async (job, ctx) => {
    const moduleId = typeof job.payload["moduleId"] === "string" ? job.payload["moduleId"] : "";
    if (job.userId === null || moduleId === "") return { ok: false, code: "not_found", retry: false };
    const out = await opts.materials.mapModuleChunks(job.userId, moduleId);
    // A drop that was analysed before the map existed was skipped ("no_map"); its passages are linked now, so try again.
    for (const dropId of await listUnanalysedReadyDrops(db, job.userId, moduleId)) {
      await ctx.enqueue({ kind: JOB_DROP_ANALYSE, dedupeKey: dropId, payload: { dropId }, userId: job.userId });
    }
    return { ok: true, result: { mapped: out.mapped, calls: out.calls } };
  };

  return { [JOB_BUILD_MAP]: buildMap, [JOB_GENERATE_CONCEPT]: generateConcept, [JOB_MAP_CHUNKS]: mapChunks, [JOB_LINK_MODULES]: createModuleLinkHandler(env) };
}


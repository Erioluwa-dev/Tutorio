import type { CodeLanguage, MasteryState } from "@tutorio/core";
import {
  ensureModuleCourse,
  finishConceptGeneration,
  getConceptGeneration,
  getLatestJob,
  getLiveJob,
  getModuleForUser,
  getOverlayConcept,
  getModuleCourseId,
  getModuleLanguageChoice,
  listModuleLanguages,
  setModuleLanguageChoice,
  getModuleCurriculum,
  getThinkingLevel,
  isEnrolledInModule,
  listModuleConcepts,
  oldestCourseGenerationSince,
  reserveCourseGeneration,
  type ConceptGenerationStatus,
  type ConceptGenerationRow,
} from "@tutorio/db";
import { fail, ok, type Env } from "../env";
import { DEFAULT_GENERATION_LIMITS } from "../generation";
import { masteryMap, recommend } from "../progress";
import type { Result } from "../types";
import { JOB_BUILD_MAP, JOB_GENERATE_CONCEPT, moduleEnv, type ModuleServiceOptions } from "./env";
import { CONCEPT_MAX_ATTEMPTS, CONCEPT_RETRY_MS, mapRefusal, type MapRefusal } from "./jobs";

export { type ModuleServiceOptions } from "./env";

const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;

export interface ModuleMapConcept {
  conceptId: string;
  name: string;
  description: string;
  /** 1-based outline topic the concept came from, or null when the planner added it. */
  outlineTopic: number | null;
  generation: ConceptGenerationStatus;
  state: MasteryState;
  /** Names of the concepts it builds on. */
  buildsOn: string[];
}

export type ModuleMapStatus = "none" | "building" | "ready" | "refused";

export interface ModuleMapView {
  moduleId: string;
  status: ModuleMapStatus;
  /** Set when `status` is `refused`. */
  refusal: MapRefusal | null;
  /** The live build job while `status` is `building`. */
  jobId: string | null;
  /** The last build failed: a code, and when another try is allowed. */
  lastFailure: { code: string; retryAt: string } | null;
  courseId: string | null;
  concepts: ModuleMapConcept[];
  /** Where "Study this course" would start, or null when the map is not ready or nothing is left. */
  recommendedConceptId: string | null;
  languages: StudentLanguage[];
  selectedLanguage: StudentLanguage | null;
}

type StudentLanguage = Extract<CodeLanguage, "python" | "c">;

export interface ModuleService {
  getModuleMap(userId: string, moduleId: string): Promise<Result<ModuleMapView>>;
  requestModuleMap(userId: string, moduleId: string): Promise<Result<{ jobId: string } | { ready: true }>>;
  startModuleSession(userId: string, moduleId: string, conceptId?: string): Promise<Result<{ sessionId: string } | { preparingJobId: string }>>;
  startOverlaySession(userId: string, conceptId: string): Promise<Result<{ sessionId: string } | { preparingJobId: string }>>;
  chooseLanguage(userId: string, moduleId: string, language: StudentLanguage): Promise<Result<{ language: StudentLanguage }>>;
}

const canRetry = (g: ConceptGenerationRow, now: Date): boolean =>
  g.attempts < CONCEPT_MAX_ATTEMPTS && (g.lastAttemptAt === null || now.getTime() - g.lastAttemptAt.getTime() >= CONCEPT_RETRY_MS);

export function createModuleService(opts: ModuleServiceOptions): ModuleService {
  const { db, now } = opts;
  const env: Env = moduleEnv(opts);

  async function enrolledModule(userId: string, moduleId: string) {
    const mod = await getModuleForUser(db, userId, moduleId);
    if (mod === null || !(await isEnrolledInModule(db, userId, moduleId))) return null;
    return mod;
  }

  /** The first open concept the policy can send the student to, skipping concepts that failed to prepare. */
  async function recommendedConcept(userId: string, slug: string): Promise<string | null> {
    const curriculum = await env.curriculum(slug);
    if (curriculum === null) return null;
    const mastery = await masteryMap(db, userId);
    const generation = new Map<string, ConceptGenerationRow | null>();
    for (const c of curriculum.concepts) generation.set(c.id, await getConceptGeneration(db, c.id));
    const usable = (id: string): boolean => {
      const g = generation.get(id);
      return g === null || g === undefined || g.status !== "failed" || canRetry(g, now());
    };
    for (const open of curriculum.concepts.filter((c) => mastery[c.id] !== "PROFICIENT" && mastery[c.id] !== "MASTERED")) {
      const target = recommend(curriculum, open.id, mastery).concept_id;
      if (usable(target)) return target;
    }
    return null;
  }

  async function getModuleMap(userId: string, moduleId: string): Promise<Result<ModuleMapView>> {
    const mod = await enrolledModule(userId, moduleId);
    if (mod === null) return fail("not_found", "course not found");
    const languages = (await listModuleLanguages(db, moduleId)).filter((language): language is StudentLanguage => language === "python" || language === "c");
    const selected = await getModuleLanguageChoice(db, userId, moduleId);
    const selectedLanguage: StudentLanguage | null = selected === "python" || selected === "c" ? selected : null;
    const base = { moduleId, refusal: null, jobId: null, lastFailure: null, courseId: await getModuleCourseId(db, userId, moduleId), concepts: [], recommendedConceptId: null, languages, selectedLanguage };
    const link = await getModuleCurriculum(db, moduleId);
    if (link === null) {
      const live = await getLiveJob(db, JOB_BUILD_MAP, moduleId);
      if (live !== null) return ok({ ...base, status: "building", jobId: live.id });
      const refusal = await mapRefusal(opts, mod, userId);
      if (refusal !== null) return ok({ ...base, status: "refused", refusal });
      const last = await getLatestJob(db, JOB_BUILD_MAP, moduleId);
      const lastFailure =
        last?.status === "failed" ? { code: last.lastError ?? "map_failed", retryAt: new Date(last.updatedAt.getTime() + HOUR_MS).toISOString() } : null;
      return ok({ ...base, status: "none", lastFailure });
    }
    const curriculum = await env.curriculum(link.slug);
    if (curriculum === null) return fail("curriculum_not_found", "curriculum not found");
    const mastery = await masteryMap(db, userId);
    const rows = new Map((await listModuleConcepts(db, moduleId)).map((r) => [r.conceptId, r]));
    const names = new Map(curriculum.concepts.map((c) => [c.id, c.name]));
    const concepts: ModuleMapConcept[] = curriculum.concepts.flatMap((c) => {
      const row = rows.get(c.id);
      if (row === undefined) return [];
      return [
        {
          conceptId: c.id,
          name: c.name,
          description: c.description,
          outlineTopic: row.outlineTopic,
          generation: row.generation,
          state: mastery[c.id] ?? "UNKNOWN",
          buildsOn: c.prerequisite_concept_ids.flatMap((p) => (names.has(p) ? [names.get(p) ?? p] : [])),
        },
      ];
    });
    return ok({ ...base, status: "ready", concepts, recommendedConceptId: await recommendedConcept(userId, link.slug) });
  }

  async function chooseLanguage(userId: string, moduleId: string, language: StudentLanguage) {
    if (!(await enrolledModule(userId, moduleId))) return fail("not_found", "course not found");
    if (!(await setModuleLanguageChoice(db, userId, moduleId, language))) return fail("invalid_input", "Choose a language offered by this course.");
    return ok({ language });
  }

  async function requestModuleMap(userId: string, moduleId: string): Promise<Result<{ jobId: string } | { ready: true }>> {
    const mod = await enrolledModule(userId, moduleId);
    if (mod === null) return fail("not_found", "course not found");
    if ((await getModuleCurriculum(db, moduleId)) !== null) return ok({ ready: true });
    const live = await getLiveJob(db, JOB_BUILD_MAP, moduleId);
    if (live !== null) return ok({ jobId: live.id });
    const refusal = await mapRefusal(opts, mod, userId);
    if (refusal !== null) return fail(refusal.code === "domain_unavailable" ? "topic_not_supported" : "invalid_input", refusal.message);

    const last = await getLatestJob(db, JOB_BUILD_MAP, moduleId);
    if (last?.status === "failed") {
      const retryAt = new Date(last.updatedAt.getTime() + HOUR_MS);
      if (retryAt.getTime() > now().getTime()) {
        return fail("generation_failed", "The last attempt to build this course map didn't work. You can try again later.", { resetsAt: retryAt.toISOString() });
      }
    }

    // One course-generation attempt, reserved before any model work like every other generation.
    const limit = opts.generation?.perUserPerDay ?? DEFAULT_GENERATION_LIMITS.perUserPerDay;
    const since = new Date(now().getTime() - DAY_MS);
    if (!(await reserveCourseGeneration(db, userId, since, limit, now()))) {
      const oldest = await oldestCourseGenerationSince(db, userId, since);
      return fail(
        "generation_limit",
        "You've reached the limit for course creation attempts in the last 24 hours.",
        oldest === null ? undefined : { resetsAt: new Date(oldest.getTime() + DAY_MS).toISOString() },
      );
    }
    const queued = await opts.jobs.enqueue({ kind: JOB_BUILD_MAP, dedupeKey: moduleId, payload: { moduleId, thinkingLevel: await getThinkingLevel(db, userId) }, userId, maxAttempts: 1 });
    return ok({ jobId: queued.id });
  }

  /**
   * Queues question writing for a concept that has none yet and returns the job the student waits on; null when the
   * concept is ready. Module concepts and a student's overlay topics (D-42) are prepared the same way.
   */
  async function prepareConcept(userId: string, moduleId: string, target: string): Promise<Result<{ preparingJobId: string }> | null> {
    const state = await getConceptGeneration(db, target);
    const status = state?.status ?? "pending";
    if (status !== "ready") {
      if (status === "failed" && state !== null && !canRetry(state, now())) {
        return fail("generation_failed", "This concept couldn't be prepared yet. Try another concept, or come back later.");
      }
      const live = await getLiveJob(db, JOB_GENERATE_CONCEPT, target);
      if (live !== null) return ok({ preparingJobId: live.id });
      // Failed (and due for another try) or left "generating" by a run that died: start again from pending.
      if (status !== "pending") await finishConceptGeneration(db, target, "pending", now());
      const queued = await opts.jobs.enqueue({ kind: JOB_GENERATE_CONCEPT, dedupeKey: target, payload: { moduleId, conceptId: target, thinkingLevel: await getThinkingLevel(db, userId) }, userId, maxAttempts: 1 });
      return ok({ preparingJobId: queued.id });
    }
    return null;
  }

  /**
   * Starts a session on one of the student's own extra topics (D-42). A topic that is not theirs reads as not found.
   * Its questions are prepared like a module concept's; until a question is verified it is practice-only, by the same
   * rules as any other generated question.
   */
  async function startOverlaySession(userId: string, conceptId: string): Promise<Result<{ sessionId: string } | { preparingJobId: string }>> {
    const overlay = await getOverlayConcept(db, userId, conceptId);
    if (overlay === null) return fail("not_found", "topic not found");
    const preparing = await prepareConcept(userId, overlay.moduleId, conceptId);
    if (preparing !== null) return preparing;
    const started = await opts.learning.startSession(userId, { courseId: overlay.courseId, targetConceptId: conceptId });
    return started.ok ? ok({ sessionId: started.value }) : started;
  }

  async function startModuleSession(
    userId: string,
    moduleId: string,
    conceptId?: string,
  ): Promise<Result<{ sessionId: string } | { preparingJobId: string }>> {
    if ((await enrolledModule(userId, moduleId)) === null) return fail("not_found", "course not found");
    const languages = await listModuleLanguages(db, moduleId);
    const language = await getModuleLanguageChoice(db, userId, moduleId);
    if (languages.length > 1 && (language === null || !languages.includes(language))) return fail("invalid_input", "Choose your programming language before starting this course.");
    const link = await getModuleCurriculum(db, moduleId);
    if (link === null) return fail("curriculum_not_found", "Build the course map first.");
    const known = new Set((await listModuleConcepts(db, moduleId)).map((c) => c.conceptId));
    const target = conceptId ?? (await recommendedConcept(userId, link.slug));
    if (target === null) return fail("generation_failed", "The next concepts of this course couldn't be prepared yet. Try again later.");
    if (!known.has(target)) return fail("invalid_target", "unknown target concept");

    const preparing = await prepareConcept(userId, moduleId, target);
    if (preparing !== null) return preparing;

    const courseId = await ensureModuleCourse(db, userId, moduleId, link.curriculumId);
    const started = await opts.learning.startSession(userId, { courseId, targetConceptId: target });
    return started.ok ? ok({ sessionId: started.value }) : started;
  }

  return { getModuleMap, requestModuleMap, startModuleSession, startOverlaySession, chooseLanguage };
}

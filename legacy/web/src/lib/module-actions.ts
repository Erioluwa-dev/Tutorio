import { getEnrolledConceptPreparationStatus, getUserJob, type Db } from "@tutorio/db";
import { JOB_GENERATE_CONCEPT, type LearningError, type LearningService, type ModuleService } from "@tutorio/learning";
import { z } from "zod";
import { friendlyMessage, type Outcome } from "./learning-actions";

const INVALID = "Please try again.";
const id = z.string().trim().min(1).max(200);
const moduleSchema = z.object({ moduleId: id });
const startSchema = z.object({ moduleId: id, conceptId: id.optional() });
const overlayStartSchema = z.object({ conceptId: id });
const externalStartSchema = startSchema.extend({ sessionId: id, conceptId: id });
const jobSchema = z.object({ jobId: id });
const languageSchema = z.object({ moduleId: id, language: z.enum(["python", "c"]) });

/**
 * Module errors carry messages written for students (never provider text), so the ones a student can act on are
 * shown as they are; anything else gets the generic friendly message.
 */
const OWN_MESSAGE = new Set<LearningError["code"]>(["topic_not_supported", "invalid_input", "generation_failed", "generation_limit", "curriculum_not_found"]);

function failure(error: LearningError): Outcome<never> {
  return { ok: false, message: OWN_MESSAGE.has(error.code) ? error.message : friendlyMessage(error.code) };
}

export type RequestMapResult = { jobId: string } | { ready: true };
export type StartResult = { sessionId: string } | { preparingJobId: string };

export async function chooseModuleLanguageFlow(modules: Pick<ModuleService, "chooseLanguage">, userId: string, raw: unknown): Promise<Outcome<{ language: "python" | "c" }>> {
  const parsed = languageSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, message: INVALID };
  const result = await modules.chooseLanguage(userId, parsed.data.moduleId, parsed.data.language);
  return result.ok ? { ok: true, value: result.value } : failure(result.error);
}

export async function requestMapFlow(modules: ModuleService, userId: string, raw: unknown): Promise<Outcome<RequestMapResult>> {
  const parsed = moduleSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, message: INVALID };
  const result = await modules.requestModuleMap(userId, parsed.data.moduleId);
  return result.ok ? { ok: true, value: result.value } : failure(result.error);
}

export async function startModuleFlow(modules: Pick<ModuleService, "startModuleSession">, userId: string, raw: unknown): Promise<Outcome<StartResult>> {
  const parsed = startSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, message: INVALID };
  const result = await modules.startModuleSession(userId, parsed.data.moduleId, parsed.data.conceptId);
  return result.ok ? { ok: true, value: result.value } : failure(result.error);
}

/** Starts a session on one of the student's own extra topics; the service checks that the topic is theirs. */
export async function startOverlayFlow(modules: Pick<ModuleService, "startOverlaySession">, userId: string, raw: unknown): Promise<Outcome<StartResult>> {
  const parsed = overlayStartSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, message: INVALID };
  const result = await modules.startOverlaySession(userId, parsed.data.conceptId);
  return result.ok ? { ok: true, value: result.value } : failure(result.error);
}

/** Checks the current offer and enrolment each time, including when a preparation job has finished. */
export async function startExternalPrerequisiteFlow(
  learning: Pick<LearningService, "getView">, modules: Pick<ModuleService, "startModuleSession">, userId: string, raw: unknown,
): Promise<Outcome<StartResult>> {
  const parsed = externalStartSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, message: INVALID };
  const { sessionId, moduleId, conceptId } = parsed.data;
  const current = await learning.getView(userId, sessionId);
  const destination = current.ok && current.value.kind === "external_prerequisite" ? current.value.destination : null;
  if (destination?.canStart !== true || destination.moduleId !== moduleId || destination.conceptId !== conceptId) {
    return { ok: false, message: "This prerequisite is no longer available. You can continue your current session." };
  }
  return startModuleFlow(modules, userId, { moduleId, conceptId });
}

export interface JobStatus {
  status: "queued" | "running" | "succeeded" | "failed" | "cancelled";
  /** A code (never content) for a failed job. */
  code: string | null;
}

/** The student's own job or the minimal status of shared concept preparation for an enrolled module. */
export async function jobStatusFlow(db: Db, userId: string, raw: unknown): Promise<Outcome<JobStatus>> {
  const parsed = jobSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, message: INVALID };
  const row = await getUserJob(db, userId, parsed.data.jobId);
  if (row !== null) return { ok: true, value: { status: row.status, code: row.status === "failed" ? row.lastError : null } };
  const status = await getEnrolledConceptPreparationStatus(db, userId, parsed.data.jobId, JOB_GENERATE_CONCEPT);
  if (status === null) return { ok: false, message: "We could not find that. It may have been removed." };
  return { ok: true, value: { status, code: null } };
}

import { getUserJob, type Db } from "@tutorio/db";
import type { LearningError, ModuleService } from "@tutorio/learning";
import { z } from "zod";
import { friendlyMessage, type Outcome } from "./learning-actions";

const INVALID = "Please try again.";
const id = z.string().trim().min(1).max(200);
const moduleSchema = z.object({ moduleId: id });
const startSchema = z.object({ moduleId: id, conceptId: id.optional() });
const jobSchema = z.object({ jobId: id });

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

export async function requestMapFlow(modules: ModuleService, userId: string, raw: unknown): Promise<Outcome<RequestMapResult>> {
  const parsed = moduleSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, message: INVALID };
  const result = await modules.requestModuleMap(userId, parsed.data.moduleId);
  return result.ok ? { ok: true, value: result.value } : failure(result.error);
}

export async function startModuleFlow(modules: ModuleService, userId: string, raw: unknown): Promise<Outcome<StartResult>> {
  const parsed = startSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, message: INVALID };
  const result = await modules.startModuleSession(userId, parsed.data.moduleId, parsed.data.conceptId);
  return result.ok ? { ok: true, value: result.value } : failure(result.error);
}

export interface JobStatus {
  status: "queued" | "running" | "succeeded" | "failed" | "cancelled";
  /** A code (never content) for a failed job. */
  code: string | null;
}

/** The status of one of the student's own jobs; another student's job id reads as missing. */
export async function jobStatusFlow(db: Db, userId: string, raw: unknown): Promise<Outcome<JobStatus>> {
  const parsed = jobSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, message: INVALID };
  const row = await getUserJob(db, userId, parsed.data.jobId);
  if (row === null) return { ok: false, message: "We could not find that. It may have been removed." };
  return { ok: true, value: { status: row.status, code: row.status === "failed" ? row.lastError : null } };
}

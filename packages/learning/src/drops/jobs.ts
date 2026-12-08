import { parseThinkingLevel } from "@tutorio/ai";
import {
  appendJobEvent,
  getClassDrop,
  listDropPassages,
  listMasteryStates,
  listModuleConcepts,
  listPrerequisitesOf,
  replaceDropAnalysis,
} from "@tutorio/db";
import { runAgent, type Scope } from "../env";
import type { JobHandler } from "../jobs/runner";
import { moduleEnv, type ModuleEnvOptions } from "../modules/env";
import { ClusterSchema, DROP_ANALYSE_ROLE, clusterPrompt, computeDrop, validateTopics, type ValidTopic } from "./analyse";

export const JOB_DROP_ANALYSE = "drop.analyse";

/** One cheap call (E-004): clustering is the only model step, so a second try is not worth the credits. */
export const DROP_ANALYSE_BUDGET = { maxCalls: 1, maxTokens: 30_000 } as const;

/**
 * The `drop.analyse` job (CD-004, D-40). Code decides what the drop covers, assumes and leaves unmatched; the one
 * model call only groups the unmatched passages into candidate topics, and code validates what it says. A refused or
 * failed call leaves the drop with no extra topics; it never fails the job. Events carry counts only.
 */
export function createDropJobHandlers(opts: ModuleEnvOptions): Record<string, JobHandler> {
  const { db } = opts;
  const env = moduleEnv(opts);

  const analyse: JobHandler = async (job) => {
    const dropId = typeof job.payload["dropId"] === "string" ? job.payload["dropId"] : "";
    const userId = job.userId;
    if (userId === null || dropId === "") return { ok: false, code: "not_found", retry: false };
    const drop = await getClassDrop(db, userId, dropId);
    if (drop === null) return { ok: false, code: "not_found", retry: false };

    // Without a map nothing can be matched, and calling every passage "extra" would be wrong: wait for the map.
    const moduleConcepts = await listModuleConcepts(db, drop.moduleId);
    if (moduleConcepts.length === 0) return { ok: true, result: { skipped: "no_map" } };
    const moduleConceptIds = new Set(moduleConcepts.map((c) => c.conceptId));

    const { passages, links } = await listDropPassages(db, userId, dropId);
    const coveredIds = new Set(links.map((l) => l.conceptId));
    const prerequisites = await listPrerequisitesOf(db, [...coveredIds]);
    const mastery = await listMasteryStates(db, userId, prerequisites.map((p) => p.prerequisiteId));
    const computed = computeDrop({ passageIds: passages.map((p) => p.id), links, prerequisites, mastery, moduleConceptIds });

    let topics: ValidTopic[] = [];
    if (computed.unmatched.length > 0) {
      const byId = new Map(passages.map((p) => [p.id, p.text] as const));
      const input = clusterPrompt(computed.unmatched.map((id) => ({ id, text: byId.get(id) ?? "" })));
      const scope: Scope = {
        userId,
        sessionId: null,
        budgetExceeded: false,
        thinkingLevel: parseThinkingLevel(job.payload["thinkingLevel"]),
        spend: { tokens: 0, calls: 0, maxTokens: DROP_ANALYSE_BUDGET.maxTokens, maxCalls: DROP_ANALYSE_BUDGET.maxCalls },
        trace: {
          emit: async (event) => {
            await appendJobEvent(db, userId, job.id, event);
          },
          now: opts.now,
          newId: env.newId,
          onError: (error) => {
            env.onTelemetryError?.({ role: "job_event", traceId: job.id, error: error instanceof Error ? error.name : "unknown" });
          },
        },
      };
      const out = await runAgent(env, scope, {
        tier: "fast",
        role: DROP_ANALYSE_ROLE,
        ...input.prompt,
        schema: ClusterSchema,
        inputReference: `drop:${dropId}`,
        // The reply names the student's own words; only the run and its confidence are kept.
        recordOutput: false,
      });
      topics = validateTopics(out, input.labels);
    }

    const stored = await replaceDropAnalysis(
      db,
      userId,
      dropId,
      {
        concepts: [
          ...computed.covered.map((c) => ({ conceptId: c.conceptId, role: "covered" as const, chunkCount: c.chunkCount })),
          ...computed.assumed.map((conceptId) => ({ conceptId, role: "assumed" as const, chunkCount: 0 })),
        ],
        topics,
      },
      opts.now(),
    );
    if (!stored) return { ok: false, code: "not_found", retry: false };
    return { ok: true, result: { covered: computed.covered.length, assumed: computed.assumed.length, unmatched: computed.unmatched.length, topics: topics.length } };
  };

  return { [JOB_DROP_ANALYSE]: analyse };
}

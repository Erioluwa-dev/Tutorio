import { parseThinkingLevel } from "@tutorio/ai";
import {
  appendJobEvent,
  getClassDrop,
  getModule,
  listDropPassages,
  listMasteryStates,
  listModuleConcepts,
  listPrerequisitesOf,
  replaceDropAnalysis,
  setDropMapExtended,
  upsertDropSheet,
} from "@tutorio/db";
import { scrubSheet } from "../notes/sheets";
import { reserveNotesCall } from "../notes/quota";
import { runAgent, type Scope } from "../env";
import type { JobHandler } from "../jobs/runner";
import { JOB_MAP_CHUNKS, moduleEnv, type ModuleEnvOptions, type ModuleServiceOptions } from "../modules/env";
import { queueMapBuild } from "../modules/map-build";
import { growCustomModule } from "../modules/growth";
import { dropLeakTargets, enforceProvenance, prepareDropNotes, writeDropNotes } from "./notes";
import { ClusterSchema, DROP_ANALYSE_ROLE, clusterPrompt, computeDrop, validateTopics, type ValidTopic } from "./analyse";

export const JOB_DROP_ANALYSE = "drop.analyse";
export const JOB_DROP_NOTES = "drop.notes";

/** One planner, three writers, one editor; the single-call fallback replaces them, so five calls is the most any path makes. */
export const DROP_NOTES_BUDGET = { maxCalls: 5, maxTokens: 80_000 } as const;

/** One cheap call (E-004): clustering is the only model step, so a second try is not worth the credits. */
export const DROP_ANALYSE_BUDGET = { maxCalls: 1, maxTokens: 30_000 } as const;

/**
 * The `drop.analyse` job (CD-004, D-40). Code decides what the drop covers, assumes and leaves unmatched; the one
 * model call only groups the unmatched passages into candidate topics, and code validates what it says. A refused or
 * failed call leaves the drop with no extra topics; it never fails the job. Events carry counts only.
 */
export function createDropJobHandlers(opts: ModuleEnvOptions & Pick<ModuleServiceOptions, "generation">): Record<string, JobHandler> {
  const { db } = opts;
  const env = moduleEnv(opts);

  const analyse: JobHandler = async (job, ctx) => {
    const dropId = typeof job.payload["dropId"] === "string" ? job.payload["dropId"] : "";
    const userId = job.userId;
    if (userId === null || dropId === "") return { ok: false, code: "not_found", retry: false };
    const drop = await getClassDrop(db, userId, dropId);
    if (drop === null) return { ok: false, code: "not_found", retry: false };

    const mod = await getModule(db, drop.moduleId);
    // Only a student's own module grows, and once per drop (D-43); a shared module's map never changes here (D-40).
    const growable = mod !== null && mod.ownerUserId === userId && drop.mapExtendedAt === null;
    const moduleConcepts = await listModuleConcepts(db, drop.moduleId);
    // Without a map nothing can be matched, and calling every passage "extra" would be wrong: wait for the map.
    if (moduleConcepts.length === 0 && !growable) {
      // A catalogue module nobody has opened yet has no map: ask for it (same quota and dedupe as the course page) and
      // the map_chunks re-trigger runs this analysis again. A refused build leaves the skip as it is. A student's own
      // module has no outline to build from; it only grows from its drops (D-43).
      if (mod !== null && mod.ownerUserId === null) {
        const built = await queueMapBuild(opts, ctx, mod, userId);
        if (built.kind === "queued") return { ok: true, result: { skipped: "no_map", mapRequested: true } };
      }
      return { ok: true, result: { skipped: "no_map" } };
    }
    const moduleConceptIds = new Set(moduleConcepts.map((c) => c.conceptId));

    const { passages, links } = await listDropPassages(db, userId, dropId);
    const coveredIds = new Set(links.map((l) => l.conceptId));
    const prerequisites = await listPrerequisitesOf(db, [...coveredIds]);
    const mastery = await listMasteryStates(db, userId, prerequisites.map((p) => p.prerequisiteId));
    const computed = computeDrop({ passageIds: passages.map((p) => p.id), links, prerequisites, mastery, moduleConceptIds });

    if (growable && computed.unmatched.length > 0 && (await setDropMapExtended(db, userId, dropId, opts.now()))) {
      const byText = new Map(passages.map((p) => [p.id, p.text] as const));
      const added = await growCustomModule(env, db, {
        mod,
        userId,
        unmatched: computed.unmatched.map((id) => byText.get(id) ?? ""),
        thinkingLevel: parseThinkingLevel(job.payload["thinkingLevel"]),
      });
      if (added > 0) {
        // The passages are mapped against the grown map first; that job asks for this analysis again, so nothing is stored now.
        await ctx.enqueue({ kind: JOB_MAP_CHUNKS, dedupeKey: `${userId}:${drop.moduleId}`, payload: { moduleId: drop.moduleId }, userId });
        return { ok: true, result: { grown: added } };
      }
    }
    if (moduleConcepts.length === 0) return { ok: true, result: { skipped: "no_map" } };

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

  /** The `drop.notes` job (CD-007): class notes grounded only in this drop's passages. Events carry counts only. */
  const notes: JobHandler = async (job) => {
    const dropId = typeof job.payload["dropId"] === "string" ? job.payload["dropId"] : "";
    const userId = job.userId;
    if (userId === null || dropId === "") return { ok: false, code: "not_found", retry: false };
    const drop = await getClassDrop(db, userId, dropId);
    if (drop === null) return { ok: false, code: "not_found", retry: false };
    if (drop.analysedAt === null) return { ok: false, code: "not_analysed", retry: false };
    const prepared = await prepareDropNotes(db, userId, drop);
    if (prepared === null) return { ok: false, code: "not_found", retry: false };
    if (prepared.sources.hits.length === 0) return { ok: true, result: { skipped: "no_material" } };

    const reservation = await reserveNotesCall(env, userId, opts.now());
    if (reservation === null) return { ok: false, code: "notes_limit", retry: false };
    const scope: Scope = {
      userId,
      sessionId: null,
      budgetExceeded: false,
      thinkingLevel: parseThinkingLevel(job.payload["thinkingLevel"]),
      spend: { tokens: 0, calls: 0, maxTokens: DROP_NOTES_BUDGET.maxTokens, maxCalls: DROP_NOTES_BUDGET.maxCalls },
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
    const out = await writeDropNotes(env, scope, prepared.input, prepared.sources.hits, reservation.traceId);
    // No stored fallback: an outline of topic names is not class notes, so a failed run keeps whatever was there before.
    if (out === null) return { ok: false, code: "generation_failed", retry: false };
    const title = `${drop.title} notes`;
    const targets = await dropLeakTargets(db, userId, drop.moduleId);
    const checked = enforceProvenance({ title: out.title, sections: out.sections, selfCheck: out.self_check }, prepared.sources.refs);
    const content = scrubSheet(checked, title, targets);
    if (content.sections.length === 0) return { ok: false, code: "generation_failed", retry: false };
    const row = await upsertDropSheet(db, userId, drop.moduleId, dropId, { content, groundedHash: prepared.hash, traceId: reservation.traceId, buildOrder: reservation.buildOrder }, opts.now());
    if (row === null) return { ok: false, code: "not_found", retry: false };
    return { ok: true, result: { sections: content.sections.length, points: content.sections.reduce((n, s) => n + s.points.length, 0), citations: content.citations.length } };
  };

  return { [JOB_DROP_ANALYSE]: analyse, [JOB_DROP_NOTES]: notes };
}

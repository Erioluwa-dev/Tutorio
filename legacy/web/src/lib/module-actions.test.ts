import { expect, test } from "bun:test";
import { recursionCurriculum, unilagCs100FirstSemester } from "@tutorio/content";
import { cancelJob, enqueueJob, enrolInModule, listModules, seedModules, storeModuleMap, unenrolFromModule, user } from "@tutorio/db";
import { createTestDb } from "@tutorio/db/testing";
import { JOB_GENERATE_CONCEPT, type ExternalPrerequisiteView, type LearningService, type ModuleService } from "@tutorio/learning";
import { jobStatusFlow, startExternalPrerequisiteFlow, startOverlayFlow } from "./module-actions";
import { waitForModuleJob } from "./module-job-poll";

test("starts the offered concept only while the student can still take that route", async () => {
  const requested = { sessionId: "origin-session", moduleId: "sta111", conceptId: "basic-concepts" };
  const view: ExternalPrerequisiteView = {
    kind: "external_prerequisite", sessionId: requested.sessionId, courseId: "spss-course", conceptId: "intro-spss", conceptName: "Introduction to SPSS",
    context: { courseTitle: "SPSS", mode: "learning", stage: "Course prerequisite", learning: "Introduction to SPSS", why: "It needs basic statistics.", next: "Choose where to study." },
    progress: { diagnostic: null, review: null, masteryState: "UNKNOWN", concept: { position: 1, total: 6 } },
    allowedActions: ["continue", "pause"], budgetExceeded: false,
    destination: { moduleId: requested.moduleId, moduleCode: "STA111", conceptId: requested.conceptId, conceptName: "Basic concepts", canStart: true },
  };
  const calls: string[][] = [];
  const modules: Pick<ModuleService, "startModuleSession"> = {
    startModuleSession: (userId, moduleId, conceptId) => {
      calls.push([userId, moduleId, conceptId ?? ""]);
      return Promise.resolve({ ok: true, value: { preparingJobId: "prepare-sta111" } });
    },
  };
  const learning: Pick<LearningService, "getView"> = {
    getView: (userId, sessionId) => Promise.resolve(userId === "alice" && sessionId === requested.sessionId
      ? { ok: true, value: view }
      : { ok: false, error: { code: "not_found", message: "session not found" } }),
  };
  expect(await startExternalPrerequisiteFlow(learning, modules, "alice", requested)).toEqual({ ok: true, value: { preparingJobId: "prepare-sta111" } });
  expect(await startExternalPrerequisiteFlow(learning, modules, "bob", requested)).toMatchObject({ ok: false });
  expect(await startExternalPrerequisiteFlow(learning, modules, "alice", { ...requested, conceptId: "another-concept" })).toMatchObject({ ok: false });
  if (view.destination === null) throw new Error("expected a destination");
  view.destination.canStart = false;
  expect(await startExternalPrerequisiteFlow(learning, modules, "alice", requested)).toMatchObject({ ok: false });
  view.destination = null;
  expect(await startExternalPrerequisiteFlow(learning, modules, "alice", requested)).toMatchObject({ ok: false });
  expect(calls).toEqual([["alice", "sta111", "basic-concepts"]]);
});

test("an enrolled student can watch shared concept preparation, including cancellation", async () => {
  const db = await createTestDb();
  const now = new Date("2026-11-26T12:00:00Z");
  await db.insert(user).values(["alice", "bob"].map((id) => ({ id, name: id, email: `${id}@example.com` })));
  await seedModules(db, unilagCs100FirstSemester);
  const mod = (await listModules(db, { institution: "UNILAG", level: 100, semester: "first" })).find((entry) => entry.code === "STA111");
  if (mod === undefined) throw new Error("expected STA111");
  await storeModuleMap(db, { moduleId: mod.id, curriculum: recursionCurriculum, builtBy: "alice", builtFrom: { outline: true, syllabusFiles: 0, notesFiles: 0 }, outlineTopics: new Map() });
  const conceptId = "base-case";
  const shared = await enqueueJob(db, { kind: JOB_GENERATE_CONCEPT, userId: "alice", dedupeKey: conceptId, payload: { moduleId: mod.id, conceptId } }, now);
  expect(await jobStatusFlow(db, "bob", { jobId: shared.id })).toMatchObject({ ok: false });
  await enrolInModule(db, "bob", mod.id);
  expect(await jobStatusFlow(db, "bob", { jobId: shared.id })).toEqual({ ok: true, value: { status: "queued", code: null } });
  const privateJob = await enqueueJob(db, { kind: "module.map_chunks", userId: "alice", dedupeKey: conceptId, payload: { moduleId: mod.id, conceptId } }, now);
  expect(await jobStatusFlow(db, "bob", { jobId: privateJob.id })).toMatchObject({ ok: false });
  await cancelJob(db, shared.id, now);
  expect(await jobStatusFlow(db, "bob", { jobId: shared.id })).toEqual({ ok: true, value: { status: "cancelled", code: null } });
  await unenrolFromModule(db, "bob", mod.id);
  expect(await jobStatusFlow(db, "bob", { jobId: shared.id })).toMatchObject({ ok: false });
});

test("job polling returns control when a preparation is cancelled or its status cannot be read", async () => {
  let reads = 0;
  const hasLeft = () => false;
  const delay = () => Promise.resolve();
  expect(await waitForModuleJob(() => Promise.resolve({ ok: true, value: { status: ++reads === 1 ? "queued" : "cancelled", code: null } }), hasLeft, delay))
    .toBe("cancelled");
  expect(await waitForModuleJob(() => Promise.resolve({ ok: false, message: "unavailable" }), hasLeft, delay)).toBe("unavailable");
  expect(await waitForModuleJob(() => Promise.reject(new Error("network")), hasLeft, delay)).toBe("unavailable");
  expect(await waitForModuleJob(() => Promise.resolve({ ok: true, value: { status: "succeeded", code: null } }), hasLeft, delay)).toBe("succeeded");
});

test("starting an extra topic passes the student and topic to the service and maps its answers", async () => {
  const calls: string[][] = [];
  const modules: Pick<ModuleService, "startOverlaySession"> = {
    startOverlaySession: (userId, conceptId) => {
      calls.push([userId, conceptId]);
      if (userId === "bob") return Promise.resolve({ ok: false, error: { code: "not_found", message: "topic not found" } });
      return Promise.resolve({ ok: true, value: conceptId === "ready" ? { sessionId: "s1" } : { preparingJobId: "j1" } });
    },
  };
  expect(await startOverlayFlow(modules, "alice", { conceptId: "ready" })).toEqual({ ok: true, value: { sessionId: "s1" } });
  expect(await startOverlayFlow(modules, "alice", { conceptId: "new" })).toEqual({ ok: true, value: { preparingJobId: "j1" } });
  const refused = await startOverlayFlow(modules, "bob", { conceptId: "ready" });
  expect(refused.ok).toBe(false);
  if (!refused.ok) expect(refused.message).not.toContain("topic not found");
  expect(await startOverlayFlow(modules, "alice", { conceptId: "" })).toMatchObject({ ok: false });
  expect(await startOverlayFlow(modules, "alice", null)).toMatchObject({ ok: false });
  expect(calls).toHaveLength(3);
});

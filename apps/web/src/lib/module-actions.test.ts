import { expect, test } from "bun:test";
import type { ExternalPrerequisiteView, LearningService, ModuleService } from "@tutorio/learning";
import { startExternalPrerequisiteFlow } from "./module-actions";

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

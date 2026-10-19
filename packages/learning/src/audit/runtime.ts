import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createDefaultProviders, createGateway, defaultConfig, type RunRecord } from "@tutorio/ai";
import { recursionCurriculum } from "@tutorio/content";
import { seedCurriculum, user } from "@tutorio/db";
import { createTestDb } from "@tutorio/db/testing";
import { z } from "zod";
import { leaksAnswer } from "../checks";
import { createLearningService, createPyodideRunner, createRunBuffer, type Result, type SessionView } from "../index";

// Audit only: isolated in-memory database, real configured model providers.
// From packages/learning: bun --env-file=../../.env.local src/audit/runtime.ts
// Writes dated evidence under docs/; provider requests consume tokens/quota.
delete process.env["TEST_DATABASE_URL"];

const USER = "audit";
const events: { label: string; data: unknown }[] = [];
function log(label: string, data: unknown = {}): void {
  events.push({ label, data });
  console.log(JSON.stringify({ label, data }));
}
function value<T>(r: Result<T>): T {
  if (!r.ok) throw new Error(r.error.code);
  return r.value;
}

const runs: RunRecord[] = [];
const buffer = createRunBuffer();
const gateway = createGateway({
  config: defaultConfig,
  providers: createDefaultProviders(process.env),
  onRun(r) {
    runs.push(r);
    buffer.onRun(r);
    log("provider", { role: r.role, provider: r.provider, model: r.model, status: r.status, latencyMs: r.latencyMs, error: r.error });
  },
});
const db = await createTestDb();
await seedCurriculum(db, recursionCurriculum);
await db.insert(user).values({ id: USER, name: "Audit", email: "audit@example.invalid" });
const runner = createPyodideRunner();
const svc = createLearningService({
  db,
  gateway,
  now: () => new Date(),
  runs: buffer,
  curriculumSlug: "recursion",
  codeRunner: runner,
  onGenerationStats: (s) => { log("generation-stats", s); },
});
const show = (v: SessionView): void => { log("view", {
    kind: v.kind,
    concept: v.conceptId,
    mastery: v.progress.masteryState,
    ...("fallback" in v ? { fallback: v.fallback } : {}),
    ...("phase" in v ? { phase: v.phase } : {}),
  }); };

let failed = false;
try {
  const sandbox = await runner?.run(["print(2 + 3)"]);
  log("sandbox", { available: runner !== null, result: sandbox });
  if (sandbox?.[0]?.ok !== true || sandbox[0].stdout !== "5\n") throw new Error("sandbox probe failed");
  const leakProbe = recursionCurriculum.questions.find((q) => q.answer_type === "exact_value" && q.expected_answer === "4");
  if (leakProbe !== undefined) {
    log("leak-reproduction", { digit: leaksAnswer(leakProbe, "The answer is 4."), word: leaksAnswer(leakProbe, "The answer is four.") });
  }
  const courseId = value(await svc.startCourse(USER, { selfReportedConfidence: "low" }));
  const sessionId = value(await svc.startSession(USER, { courseId, targetConceptId: "base-case" }));
  let v = value(await svc.getView(USER, sessionId));
  const diagnostic: Record<string, string> = { "cs-frames-1": "3", "cs-order-1": "c", "bc-identify-1": "a", "bc-missing-1": "a" };
  while (v.kind === "diagnostic_question") {
    show(v);
    const response = diagnostic[v.question.id];
    v = value(
      await svc.submitAnswer(USER, sessionId, {
        questionId: v.question.id,
        response: response ?? "",
        selfReportedConfidence: "high",
        ...(response === undefined ? { dontKnow: true } : {}),
      }),
    );
  }
  show(v);
  let answeredWrong = false;
  for (let i = 0; i < 16 && v.kind !== "mastery_summary" && v.kind !== "completed"; i++) {
    if (v.kind === "practice_question") {
      const questionId: string = v.question.id;
      if (!answeredWrong) {
        log("hint", await svc.requestHint(USER, sessionId, { questionId }));
        answeredWrong = true;
        v = value(await svc.submitAnswer(USER, sessionId, { questionId, response: "999999", selfReportedConfidence: "high" }));
      } else {
        const expected = recursionCurriculum.questions.find((q) => q.id === questionId)?.expected_answer;
        if (expected === undefined) {
          log("free-text-stop", { id: questionId });
          break;
        }
        v = value(await svc.submitAnswer(USER, sessionId, { questionId, response: expected, selfReportedConfidence: "high" }));
      }
    } else {
      v = value(await svc.continue(USER, sessionId));
    }
    show(v);
  }
  const dashboard = await svc.getDashboard(USER);
  log("dashboard", {
    courses: dashboard.courses.map((c) => ({ title: c.title, mastery: c.mastery.map((m) => ({ concept: m.conceptId, state: m.state })) })),
  });
  const notes = await svc.requestStudyNote(USER, courseId, "base-case");
  log("notes", notes.ok
    ? { ok: true, fallback: notes.value.content.fallback, visual: notes.value.visual?.kind, workedExample: notes.value.content.workedExample !== null }
    : notes);
  const exported = await svc.exportStudyNote(USER, courseId, "base-case");
  log("export", exported.ok ? { ok: true, characters: exported.value.markdown.length } : exported);
  log("pause", (await svc.pause(USER, sessionId)).ok);
  log("resume", (await svc.resume(USER, sessionId)).ok);
  const probe = await gateway.call({
    tier: "verifier",
    role: "audit.verifier",
    system: "Return a JSON object with answer as a string. Compute accurately.",
    user: "What is 17 plus 25?",
    schema: z.object({ answer: z.string() }),
    traceId: crypto.randomUUID(),
  });
  log("verifier", probe.ok ? { ok: true, answer: probe.output.answer, provider: probe.run.provider } : { ok: false });
  log("generation-start");
  const generated = await svc.startTopicCourse(USER, {
    topic: "Adding two positive single-digit whole numbers",
    goal: "class",
    level: "beginner",
    selfReportedConfidence: "low",
  });
  log("generated-course", generated.ok ? { ok: true } : generated);
  if (generated.ok) log("generated-session", { ok: (await svc.startSession(USER, generated.value)).ok });
} catch (e) {
  failed = true;
  log("audit-error", { message: e instanceof Error ? e.message : "unknown" });
}

const summary = { calls: runs.length, succeeded: runs.filter((r) => r.status === "succeeded").length };
await writeFile(join(import.meta.dirname, "../../../../docs/AUDIT_RUNTIME_2026-10-18.json"), JSON.stringify({ events, summary }, null, 2));
failed ||= events.some(({ data }) => data === false ||
  typeof data === "object" && data !== null && "ok" in data && data.ok === false);
process.exit(failed ? 1 : 0);

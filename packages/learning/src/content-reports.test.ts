import { describe, expect, test } from "bun:test";
import { recursionCurriculum } from "@tutorio/content";
import { listOpenContentReports, seedCurriculum, upsertStudyNote, user, type Db } from "@tutorio/db";
import { createTestDb } from "@tutorio/db/testing";
import { createLearningService, MAX_REPORT_EXCERPT_CHARS, REPORTS_PER_DAY } from "./index";
import { createFakeGateway } from "./test-support";
import type { LearningService, Result, SessionView } from "./types";

const SLUG = recursionCurriculum.slug;
const keyOf = (id: string): string => recursionCurriculum.questions.find((q) => q.id === id)?.expected_answer ?? "";

function expectOk<T>(r: Result<T>): T {
  if (!r.ok) throw new Error(`${r.error.code}: ${r.error.message}`);
  return r.value;
}

async function setup(): Promise<{ db: Db; svc: LearningService; courseId: string; sessionId: string; conceptId: string }> {
  const db = await createTestDb();
  await seedCurriculum(db, recursionCurriculum);
  for (const id of ["alice", "bob"]) await db.insert(user).values({ id, name: id, email: `${id}@example.com` });
  const svc = createLearningService({ db, gateway: createFakeGateway().gateway, curriculumSlug: SLUG, now: () => new Date() });
  const courseId = expectOk(await svc.startCourse("alice", { curriculumSlug: SLUG, selfReportedConfidence: "low" }));
  const sessionId = expectOk(await svc.startSession("alice", { courseId, targetConceptId: "functions" }));
  const view = expectOk(await svc.getView("alice", sessionId));
  return { db, svc, courseId, sessionId, conceptId: view.conceptId };
}

/** Answers correctly until the session shows a feedback screen. */
async function toFeedback(svc: LearningService, sessionId: string): Promise<SessionView> {
  let view = expectOk(await svc.getView("alice", sessionId));
  for (let guard = 0; guard < 10 && view.kind !== "feedback"; guard++) {
    view =
      view.kind === "diagnostic_question" || view.kind === "practice_question"
        ? expectOk(await svc.submitAnswer("alice", sessionId, { questionId: view.question.id, response: keyOf(view.question.id), selfReportedConfidence: "high" }))
        : expectOk(await svc.continue("alice", sessionId));
  }
  if (view.kind !== "feedback") throw new Error("never reached feedback");
  return view;
}

describe("reporting teaching, feedback, tutor replies and notes (E-014)", () => {
  test("teaching text can be reported once; a repeat is accepted and ignored; text is cleaned", async () => {
    const { db, svc, sessionId, conceptId } = await setup();
    const input = { kind: "teaching" as const, sessionId, conceptId, reason: "incorrect" as const };
    expect(await svc.reportContent("alice", { ...input, note: "  It says 5  ", excerpt: "x".repeat(MAX_REPORT_EXCERPT_CHARS + 50) })).toEqual({ ok: true, value: { created: true } });
    expect(await svc.reportContent("alice", { ...input, reason: "unclear" })).toEqual({ ok: true, value: { created: false } });
    const queue = await listOpenContentReports(db);
    expect(queue).toHaveLength(1);
    expect(queue[0]).toMatchObject({ kind: "teaching", reason: "incorrect", note: "It says 5", sessionId });
    expect(queue[0]?.excerpt).toHaveLength(MAX_REPORT_EXCERPT_CHARS);
  });

  test("feedback can be reported only while it is the current screen", async () => {
    const { db, svc, sessionId, conceptId } = await setup();
    const input = { kind: "feedback" as const, sessionId, conceptId, reason: "unclear" as const };
    expect(await svc.reportContent("alice", input)).toMatchObject({ ok: false, error: { code: "not_found" } });
    const fb = await toFeedback(svc, sessionId);
    expect(await svc.reportContent("alice", { ...input, conceptId: fb.conceptId })).toEqual({ ok: true, value: { created: true } });
    expect(await svc.reportContent("alice", { ...input, conceptId: fb.conceptId })).toEqual({ ok: true, value: { created: false } });
    expect(await listOpenContentReports(db)).toHaveLength(1);
  });

  test("a tutor reply is stored as the excerpt; the same reply is one report, another reply is another", async () => {
    const { db, svc, sessionId, conceptId } = await setup();
    const input = { kind: "tutor" as const, sessionId, conceptId, reason: "incorrect" as const };
    expect(await svc.reportContent("alice", input)).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    expect(await svc.reportContent("alice", { ...input, excerpt: "A base case is the recursive step." })).toEqual({ ok: true, value: { created: true } });
    expect(await svc.reportContent("alice", { ...input, excerpt: "  A base case is the recursive step.  " })).toEqual({ ok: true, value: { created: false } });
    expect(await svc.reportContent("alice", { ...input, excerpt: "Recursion never ends." })).toEqual({ ok: true, value: { created: true } });
    expect((await listOpenContentReports(db)).map((r) => r.excerpt)).toEqual(["A base case is the recursive step.", "Recursion never ends."]);
  });

  test("a study note can be reported by its owner", async () => {
    const { db, svc, courseId } = await setup();
    const input = { kind: "notes" as const, courseId, conceptId: "base-case", reason: "other" as const, excerpt: "Base cases stop the recursion." };
    expect(await svc.reportContent("alice", input)).toMatchObject({ ok: false, error: { code: "not_found" } });
    const content = {
      schemaVersion: 1 as const,
      tldr: "Base cases stop the recursion.",
      keyIdeas: [],
      workedExample: null,
      pitfalls: [],
      tryNext: null,
      evidence: { masteryState: "DEVELOPING" as const, attemptsCounted: 0, correct: 0, independentCorrect: 0, transferCorrect: 0, lastAttemptAt: null, activeMisconceptions: 0, asOf: new Date().toISOString() },
      sources: { curriculumVersion: recursionCurriculum.version, questionIds: [], misconceptionIds: [] },
      fallback: false,
    };
    const note = await upsertStudyNote(db, "alice", { conceptId: "base-case", content, groundedHash: "h" }, new Date());
    expect(await svc.reportContent("alice", input)).toEqual({ ok: true, value: { created: true } });
    expect(await svc.reportContent("alice", input)).toEqual({ ok: true, value: { created: false } });
    expect(await svc.reportContent("bob", input)).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(await listOpenContentReports(db)).toMatchObject([{ kind: "notes", noteSummary: note.content.tldr, conceptName: expect.any(String) as unknown }]);
  });

  test("it is scoped to the student and the course; bad input is rejected before anything is stored", async () => {
    const { db, svc, sessionId, conceptId } = await setup();
    const input = { kind: "teaching" as const, sessionId, conceptId, reason: "incorrect" as const };
    expect(await svc.reportContent("bob", input)).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(await svc.reportContent("alice", { ...input, conceptId: "no-such-concept" })).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(await svc.reportContent("alice", { ...input, sessionId: "no-such-session" })).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(await svc.reportContent("alice", { ...input, reason: "spam" as never })).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    expect(await svc.reportContent("alice", { ...input, note: "x".repeat(501) })).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    expect(await listOpenContentReports(db)).toEqual([]);
  });

  test("a student can send only so many content reports a day", async () => {
    const { svc, sessionId, conceptId } = await setup();
    const results: string[] = [];
    for (let i = 0; i <= REPORTS_PER_DAY; i++) {
      const r = await svc.reportContent("alice", { kind: "tutor", sessionId, conceptId, reason: "other", excerpt: `reply ${String(i)}` });
      results.push(r.ok ? "ok" : r.error.code);
    }
    expect(results.filter((r) => r === "ok")).toHaveLength(REPORTS_PER_DAY);
    expect(results.at(-1)).toBe("report_limit");
  });
});

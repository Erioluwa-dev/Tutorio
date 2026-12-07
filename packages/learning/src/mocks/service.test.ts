import { describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { createFakeGateway } from "../test-support";
import type { Env } from "../env";
import { createRegradeHandler, JOB_KEYS_REGRADE } from "../regrade/handler";
import { createMockService } from "./service";
import { createTestDb } from "@tutorio/db/testing";
import type { Curriculum } from "@tutorio/core";
import {
  attempt,
  claimJobs,
  confirmPaper,
  createPastPaper,
  enqueueJob,
  getLatestMockResult,
  isEnrolledInModule,
  listModuleConcepts,
  listUserAttempts,
  setThinkingLevel,
  materialUpload,
  module,
  moduleEnrolment,
  question,
  storeModuleMap,
  storePaperExtraction,
  user,
} from "@tutorio/db";

const START_TIME = new Date("2026-04-01T10:00:00Z");
const CURRICULUM: Curriculum = {
  id: "mock-cur",
  slug: "mock-cur",
  title: "Mock module",
  version: "1",
  status: "generated",
  concepts: [{
    id: "mock-topic",
    curriculum_id: "mock-cur",
    name: "Topic",
    description: "Topic description",
    prerequisite_concept_ids: [],
    difficulty: 1,
  }],
  questions: [],
  misconceptions: [],
};

async function fixture() {
  const db = await createTestDb();
  await db.insert(user).values({ id: "mock-user", name: "Mock User", email: "mock-user@example.com" });
  await db.insert(module).values({
    id: "mock-module",
    institution: "UNILAG",
    programme: "CS",
    level: 100,
    semester: "first",
    code: "MOCK101",
    title: "Mock module",
    topics: ["Topic"],
    domain: "math",
  });
  await db.insert(moduleEnrolment).values({ id: "mock-enrolment", userId: "mock-user", moduleId: "mock-module" });
  expect(await storeModuleMap(db, {
    moduleId: "mock-module",
    curriculum: CURRICULUM,
    builtBy: "mock-user",
    builtFrom: { outline: true, syllabusFiles: 0, notesFiles: 0 },
    outlineTopics: new Map([["mock-topic", 1]]),
  })).toBe(true);

  const uploadId = "mock-upload";
  await db.insert(materialUpload).values({
    id: uploadId,
    userId: "mock-user",
    moduleId: "mock-module",
    kind: "past_paper",
    fileName: "paper.pdf",
    mimeType: "application/pdf",
    sizeBytes: 100,
    storageKey: "mock-paper-key",
    status: "ready",
  });
  const paper = await createPastPaper(db, {
    uploadId,
    userId: "mock-user",
    moduleId: "mock-module",
    status: "extracting",
  }, START_TIME);
  await storePaperExtraction(db, {
    paperId: paper.id,
    curriculumId: CURRICULUM.id,
    meta: { year: 2025, session: "2025", semester: "first", label: "Practice paper" },
    stems: [],
    items: Array.from({ length: 12 }, (_, index) => ({
      number: String(index + 1),
      stemKey: null,
      prompt: `Question ${String(index + 1)}`,
      itemType: "exact_value" as const,
      marks: 1,
      options: [],
      language: "python" as const,
      diagramNote: null,
      needsDiagram: false,
      conceptIds: ["mock-topic"],
      printedAnswer: null,
    })),
  }, START_TIME);
  expect((await confirmPaper(db, "mock-user", paper.id, START_TIME)).ok).toBe(true);
  await db.update(question)
    .set({ keyStatus: "verified", expectedAnswer: "A", keyVersion: 1 })
    .where(eq(question.curriculumId, CURRICULUM.id));

  let clock = START_TIME.getTime();
  const now = () => new Date(clock);
  const gateway = createFakeGateway();
  const service = createMockService({
    db,
    gateway: gateway.gateway,
    now,
    jobs: { enqueue: () => Promise.resolve({ id: "job", created: true }) },
    codeRunner: null,
    mathChecker: null,
  });
  expect(await isEnrolledInModule(db, "mock-user", "mock-module")).toBe(true);
  expect(await listModuleConcepts(db, "mock-module")).toHaveLength(1);

  const env: Env = {
    db,
    gateway: gateway.gateway,
    now,
    newId: () => crypto.randomUUID(),
    maxLlmCalls: 20,
    runs: undefined,
    defaultSlug: undefined,
    curriculum: () => Promise.resolve(null),
    codeRunner: null,
    mathChecker: null,
    onGenerationStats: undefined,
    forgetCurriculum: () => undefined,
  };
  return {
    db,
    env,
    gateway,
    service,
    now,
    advance: (milliseconds: number) => {
      clock += milliseconds;
    },
  };
}

async function startMock(service: Awaited<ReturnType<typeof fixture>>["service"]) {
  const started = await service.start("mock-user", "mock-module");
  if (!started.ok) throw new Error(started.error.message);
  if (!started.value.mockId) throw new Error("not enough questions to start mock");
  return started.value;
}

describe("mock exams", () => {
  test("starts from verified items and records answered work as transfer evidence", async () => {
    const { db, service } = await fixture();
    const started = await startMock(service);
    expect(started).toMatchObject({ itemCount: 12, durationSec: 840 });
    expect(await getLatestMockResult(db, "mock-user", "mock-module")).toBeNull();
    expect((await service.saveAnswer("mock-user", started.mockId, 1, "A")).ok).toBe(true);
    expect((await service.toggleFlag("mock-user", started.mockId, 2, true)).ok).toBe(true);

    const submitted = await service.submit("mock-user", started.mockId);
    expect(submitted).toMatchObject({ ok: true, value: { score: 1, maxScore: 12, percentage: 8 } });
    expect(await getLatestMockResult(db, "mock-user", "mock-module")).toMatchObject({ score: 1, maxScore: 12 });
    expect(await getLatestMockResult(db, "another-user", "mock-module")).toBeNull();
    expect(await getLatestMockResult(db, "mock-user", "another-module")).toBeNull();
    const attempts = await listUserAttempts(db, "mock-user");
    expect(attempts).toHaveLength(1);
    expect(attempts[0]?.mode).toBe("mock");
    expect((await service.results("mock-user", started.mockId)).ok).toBe(true);
  });

  test("exam marking by the model carries the student's thinking level", async () => {
    const { db, service, gateway } = await fixture();
    expect(await setThinkingLevel(db, "mock-user", "high")).toBe(true);
    const started = await startMock(service);
    const saved = await service.saveAnswer("mock-user", started.mockId, 1, "my own words");
    expect(saved.ok).toBe(true);
    // Make every item free text with a rubric, so the first answered item goes to the Evaluator.
    await db.update(question).set({
      answerType: "free_text",
      rubric: { profile: "explain_concept", must_include: [{ id: "c1", description: "says it" }], common_mistakes: [], no_credit: [], partial_min: 1 },
    }).where(eq(question.curriculumId, CURRICULUM.id));
    gateway.script("evaluator", "fail", "fail");
    expect((await service.submit("mock-user", started.mockId)).ok).toBe(true);
    const calls = gateway.callsFor("evaluator");
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.map((c) => c.thinkingLevel)).toEqual(calls.map(() => "high"));
  });

  test("a deadline rejects a late answer and the sweep submits saved responses", async () => {
    const { service, advance } = await fixture();
    const started = await startMock(service);
    expect((await service.saveAnswer("mock-user", started.mockId, 1, "A")).ok).toBe(true);
    advance(started.durationSec * 1000);
    expect((await service.saveAnswer("mock-user", started.mockId, 2, "A")).ok).toBe(false);

    await service.sweep(new Date(START_TIME.getTime() + started.durationSec * 1000));
    const result = await service.results("mock-user", started.mockId);
    expect(result).toMatchObject({
      ok: true,
      value: { score: 1, maxScore: 12, timeUsedSec: started.durationSec },
    });
  });

  test("an expired active mock is submitted before a new mock starts", async () => {
    const { service, advance } = await fixture();
    const expired = await startMock(service);
    advance(expired.durationSec * 1000);

    const next = await startMock(service);
    expect(next.mockId).not.toBe(expired.mockId);
    expect((await service.results("mock-user", expired.mockId)).ok).toBe(true);
  });

  test("a concurrent save is included when it wins the submit lock", async () => {
    const { service } = await fixture();
    const started = await startMock(service);
    const [saved] = await Promise.all([
      service.saveAnswer("mock-user", started.mockId, 1, "A"),
      service.submit("mock-user", started.mockId),
    ]);
    const result = await service.results("mock-user", started.mockId);
    if (saved.ok) {
      expect(result).toMatchObject({ ok: true, value: { score: 1 } });
    } else {
      expect(result).toMatchObject({ ok: true, value: { score: 0 } });
    }
  });

  test("E-009 regrades a mock attempt while preserving its original result", async () => {
    const { db, env, now, service } = await fixture();
    const started = await startMock(service);
    await service.saveAnswer("mock-user", started.mockId, 1, "A");
    const initial = await service.submit("mock-user", started.mockId);
    expect(initial).toMatchObject({ ok: true, value: { score: 1, percentage: 8 } });

    const [mockAttempt] = await db.select().from(attempt).where(eq(attempt.mode, "mock"));
    if (!mockAttempt) throw new Error("mock attempt was not recorded");
    expect(mockAttempt.outcome).toBe("correct");
    const [questionRow] = await db.select().from(question).where(eq(question.id, mockAttempt.questionId));
    if (!questionRow) throw new Error("mock question was not found");
    await db.update(question)
      .set({ expectedAnswer: "B", keyVersion: 2 })
      .where(eq(question.id, questionRow.id));

    const queued = await enqueueJob(db, {
      kind: JOB_KEYS_REGRADE,
      dedupeKey: questionRow.id,
      payload: { questionId: questionRow.id, keyVersion: 2, afterId: null, retired: false },
    }, now());
    const context = {
      db,
      now,
      remainingBudgetMs: () => 60_000,
      enqueue: () => Promise.resolve({ id: "", created: false }),
    };
    const handler = createRegradeHandler({ db, env });
    const [firstJob] = await claimJobs(db, { kinds: [JOB_KEYS_REGRADE], limit: 1, now: now(), leaseMs: 300_000 });
    if (!firstJob || firstJob.id !== queued.id) throw new Error("regrade job was not claimed");

    const firstPage = await handler(firstJob, context);
    expect(firstPage).toMatchObject({ ok: true, continueAfterMs: 0 });
    const [finalJob] = await claimJobs(db, { kinds: [JOB_KEYS_REGRADE], limit: 1, now: now(), leaseMs: 300_000 });
    if (!finalJob) throw new Error("regrade continuation was not claimed");
    await handler(finalJob, context);

    const [gradedAttempt] = await db.select().from(attempt).where(eq(attempt.id, mockAttempt.id));
    expect(gradedAttempt).toMatchObject({ outcome: "correct", regradedOutcome: "incorrect", mode: "mock" });
    expect(await service.results("mock-user", started.mockId)).toMatchObject({
      ok: true,
      value: { score: 1, percentage: 8 },
    });
  });
});

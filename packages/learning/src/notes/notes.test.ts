import { describe, expect, test } from "bun:test";
import { recursionCurriculum } from "@tutorio/content";
import { AI_NOTICE_TEXT, createSession as newSessionState } from "@tutorio/core";
import {
  createCourse,
  createSession,
  insertAgentRun,
  masteryRecord,
  recordAttempt,
  seedCurriculum,
  upsertStudentMisconception,
  user,
  type Db,
} from "@tutorio/db";
import { createTestDb } from "@tutorio/db/testing";
import { createLearningService } from "../index";
import { agentOutput, createFakeGateway } from "../test-support";
import type { Result } from "../types";
import { exampleView } from "./bundle";

const CONCEPT = "base-case";

function expectOk<T>(r: Result<T>): T {
  if (!r.ok) throw new Error(`${r.error.code}: ${r.error.message}`);
  return r.value;
}

async function harness() {
  const db: Db = await createTestDb();
  await seedCurriculum(db, recursionCurriculum);
  for (const id of ["alice", "bob"]) await db.insert(user).values({ id, name: id, email: `${id}@example.com` });
  let tick = Date.parse("2026-01-01T00:00:00Z");
  const now = (): Date => new Date((tick += 1000));
  const fake = createFakeGateway();
  const svc = createLearningService({ db, gateway: fake.gateway, now });
  const develop = async (who: string): Promise<void> => {
    await db.insert(masteryRecord).values({ id: `${who}-m`, userId: who, conceptId: CONCEPT, state: "DEVELOPING" });
  };
  const courseFor = async (who: string): Promise<string> => {
    const row = await createCourse(db, who, { curriculumId: recursionCurriculum.id, selfReportedConfidence: "low" });
    return row.id;
  };
  const attemptOn = async (who: string, courseId: string, questionId: string): Promise<void> => {
    const session = await createSession(db, who, { courseId, targetConceptId: CONCEPT, state: newSessionState(CONCEPT) });
    if (session === null) throw new Error("session not created");
    await recordAttempt(db, who, { sessionId: session.id, questionId, conceptId: CONCEPT, response: "b", outcome: "correct", gradedBy: "deterministic" });
  };
  return { db, fake, svc, develop, courseFor, attemptOn };
}

const visualNone = {
  kind: "none",
  title: "",
  source_question_id: "",
  nodes: [],
  edges: [],
  columns: [],
  rows: [],
  steps: [],
};

const noteOut = (extra: Record<string, unknown> = {}) => ({
  out: agentOutput({
    tldr: "Base cases stop the recursion.",
    key_ideas: ["Idea one.", "Idea two.", "Idea three."],
    worked_example_prompt: "",
    worked_example_answer: "",
    worked_example_steps: [],
    source_question_id: "",
    pitfalls: [],
    try_next: "",
    visual: visualNone,
    ...extra,
  }),
});

const poolQuestion = () => {
  const q = recursionCurriculum.questions.find((x) => x.concept_ids.includes(CONCEPT) && !x.is_transfer && x.answer_type !== "free_text");
  if (q === undefined) throw new Error("no pool question");
  return q;
};

const transferQuestion = () => {
  const q = recursionCurriculum.questions.find((x) => x.is_transfer && x.answer_type !== "free_text");
  if (q === undefined) throw new Error("no transfer question");
  return q;
};

describe("study notes service", () => {
  test("locked below DEVELOPING", async () => {
    const { svc, courseFor } = await harness();
    const courseId = await courseFor("alice");
    const r = await svc.requestStudyNote("alice", courseId, CONCEPT);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe("notes_locked");
  });

  test("teacher prompt never contains unseen items", async () => {
    const { svc, fake, develop, courseFor, attemptOn } = await harness();
    await develop("alice");
    const courseId = await courseFor("alice");
    const seen = poolQuestion();
    await attemptOn("alice", courseId, seen.id);
    const unseen = recursionCurriculum.questions.find(
      (x) => x.concept_ids.includes(CONCEPT) && !x.is_transfer && x.answer_type !== "free_text" && x.id !== seen.id,
    );
    if (unseen === undefined) throw new Error("no second pool question");
    fake.script("teacher.notes", noteOut());
    expectOk(await svc.requestStudyNote("alice", courseId, CONCEPT));
    const calls = fake.callsFor("teacher.notes");
    expect(calls).toHaveLength(1);
    expect(calls[0]?.user.includes(transferQuestion().prompt)).toBe(false);
    expect(calls[0]?.user.includes(unseen.prompt)).toBe(false);
    expect(calls[0]?.user.includes(seen.prompt)).toBe(true);
  });

  test("second request is cached with zero new calls", async () => {
    const { svc, fake, develop, courseFor } = await harness();
    await develop("alice");
    const courseId = await courseFor("alice");
    fake.script("teacher.notes", noteOut());
    expectOk(await svc.requestStudyNote("alice", courseId, CONCEPT));
    expectOk(await svc.requestStudyNote("alice", courseId, CONCEPT));
    expect(fake.callsFor("teacher.notes")).toHaveLength(1);
  });

  test("bank example copies the pool prompt and answer", async () => {
    const { svc, fake, develop, courseFor, attemptOn } = await harness();
    await develop("alice");
    const courseId = await courseFor("alice");
    const q = poolQuestion();
    await attemptOn("alice", courseId, q.id);
    const shown = exampleView(q);
    fake.script("teacher.notes", noteOut({ source_question_id: q.id, worked_example_steps: ["Trace it."] }));
    const view = expectOk(await svc.requestStudyNote("alice", courseId, CONCEPT));
    expect(view.content.workedExample).toMatchObject({ sourceQuestionId: q.id, prompt: shown.prompt, answer: shown.answer, verifiedBy: "bank" });
  });

  test("contradicted fresh example is dropped but the note is stored", async () => {
    const { svc, fake, develop, courseFor } = await harness();
    await develop("alice");
    const courseId = await courseFor("alice");
    fake.script("teacher.notes", noteOut({ worked_example_prompt: "How many?", worked_example_answer: "3" }));
    fake.script("solver", { out: agentOutput({ answers: [{ number: 1, answer: "4" }] }) });
    const view = expectOk(await svc.requestStudyNote("alice", courseId, CONCEPT));
    expect(view.content.workedExample).toBeNull();
    expect(await svc.getStudyNote("alice", courseId, CONCEPT)).not.toBeNull();
  });

  test("visual with invented numbers is dropped", async () => {
    const { svc, fake, develop, courseFor } = await harness();
    await develop("alice");
    fake.script(
      "teacher.notes",
      noteOut({
        visual: {
          ...visualNone,
          kind: "flow",
          title: "Flow",
          nodes: [
            { id: "a", label: "Start 99991" },
            { id: "b", label: "End" },
          ],
          edges: [{ from: "a", to: "b", label: "" }],
        },
      }),
    );
    const view = expectOk(await svc.requestStudyNote("alice", await courseFor("alice"), CONCEPT));
    expect(view.visual).toBeNull();
  });

  test("trace visual for a non-pool question is dropped", async () => {
    const { svc, fake, develop, courseFor } = await harness();
    await develop("alice");
    fake.script(
      "teacher.notes",
      noteOut({ visual: { ...visualNone, kind: "call-stack", title: "Stack", source_question_id: transferQuestion().id } }),
    );
    const view = expectOk(await svc.requestStudyNote("alice", await courseFor("alice"), CONCEPT));
    expect(view.visual).toBeNull();
  });

  test("leaking tldr is replaced with the fallback", async () => {
    const { svc, fake, develop, courseFor } = await harness();
    await develop("alice");
    const leaked = transferQuestion().prompt;
    fake.script("teacher.notes", noteOut({ tldr: leaked }));
    const view = expectOk(await svc.requestStudyNote("alice", await courseFor("alice"), CONCEPT));
    expect(view.content.tldr).not.toBe(leaked);
  });

  test("stale note keeps generated content but refreshes evidence without new calls", async () => {
    const { db, svc, fake, develop, courseFor } = await harness();
    await develop("alice");
    const courseId = await courseFor("alice");
    fake.script("teacher.notes", noteOut());
    const first = expectOk(await svc.requestStudyNote("alice", courseId, CONCEPT));
    const misconception = recursionCurriculum.misconceptions.find((m) => m.concept_id === CONCEPT);
    if (misconception === undefined) throw new Error("no misconception");
    await upsertStudentMisconception(db, "alice", misconception.id, new Date("2026-01-02T00:00:00Z"));
    const second = expectOk(await svc.requestStudyNote("alice", courseId, CONCEPT));
    expect(second.outOfDate).toBe(true);
    expect(second.content).toEqual({ ...first.content, evidence: second.content.evidence });
    expect(second.content.evidence.activeMisconceptions).toBe(1);
    expect(second.content.evidence.asOf).not.toBe(first.content.evidence.asOf);
    expect(fake.callsFor("teacher.notes")).toHaveLength(1);
  });

  test("new attempts refresh page, cached-request and exported evidence without regenerating content", async () => {
    const { svc, fake, develop, courseFor, attemptOn } = await harness();
    await develop("alice");
    const courseId = await courseFor("alice");
    fake.script("teacher.notes", noteOut());
    const first = expectOk(await svc.requestStudyNote("alice", courseId, CONCEPT));
    expect(first.content.evidence.attemptsCounted).toBe(0);
    await attemptOn("alice", courseId, poolQuestion().id);
    const view = expectOk(await svc.getStudyNote("alice", courseId, CONCEPT));
    expect(view?.outOfDate).toBe(false);
    expect(view?.content.evidence).toMatchObject({ attemptsCounted: 1, correct: 1, independentCorrect: 1 });
    expect(view?.updatedAt).toBe(first.updatedAt);
    const cached = expectOk(await svc.requestStudyNote("alice", courseId, CONCEPT));
    expect(cached.content.evidence.attemptsCounted).toBe(1);
    expect(cached.content.tldr).toBe(first.content.tldr);
    expect(cached.updatedAt).toBe(first.updatedAt);
    const exported = expectOk(await svc.exportStudyNote("alice", courseId, CONCEPT));
    expect(exported.markdown).toContain("1 attempts counted (1 correct, 1 independent");
    expect(exported.markdown.trimEnd().endsWith(`_${AI_NOTICE_TEXT}_`)).toBe(true);
    expect(fake.callsFor("teacher.notes")).toHaveLength(1);
  });

  test("daily limit counts regenerations", async () => {
    const { db, svc, fake, develop, courseFor } = await harness();
    await develop("alice");
    const courseId = await courseFor("alice");
    for (let i = 0; i < 10; i++) {
      await insertAgentRun(db, { userId: "alice", traceId: `t${String(i)}`, role: "teacher.notes", tier: "standard", provider: "p", model: "m", status: "succeeded" });
    }
    fake.script("teacher.notes", noteOut());
    const r = await svc.requestStudyNote("alice", courseId, CONCEPT);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe("notes_limit");
  });

  test("note evidence excludes unverified attempts just like mastery rules", async () => {
    const { db, svc, fake, develop, courseFor, attemptOn } = await harness();
    await develop("alice");
    const courseId = await courseFor("alice");
    const q = poolQuestion();
    await seedCurriculum(db, {
      ...recursionCurriculum,
      questions: recursionCurriculum.questions.map((item) => item.id === q.id ? { ...item, verification_tier: "unverified" as const } : item),
    });
    await attemptOn("alice", courseId, q.id);
    fake.script("teacher.notes", noteOut());
    const note = expectOk(await svc.requestStudyNote("alice", courseId, CONCEPT));
    expect(note.content.evidence).toMatchObject({ attemptsCounted: 0, correct: 0, independentCorrect: 0, transferCorrect: 0 });
  });

  test("gateway failure persists a fallback note and the next request retries generation", async () => {
    const { svc, fake, develop, courseFor } = await harness();
    await develop("alice");
    const courseId = await courseFor("alice");
    fake.script("teacher.notes", "fail");
    const view = expectOk(await svc.requestStudyNote("alice", courseId, CONCEPT));
    expect(view.content.fallback).toBe(true);
    expect(expectOk(await svc.getStudyNote("alice", courseId, CONCEPT))?.content.fallback).toBe(true);

    fake.script("teacher.notes", noteOut());
    const callCount = fake.callsFor("teacher.notes").length;
    const retried = expectOk(await svc.requestStudyNote("alice", courseId, CONCEPT));
    expect(retried.content.fallback).toBe(false);
    expect(fake.callsFor("teacher.notes").length).toBeGreaterThan(callCount);
  });

  test("notes are isolated per user", async () => {
    const { svc, fake, develop, courseFor } = await harness();
    await develop("alice");
    const aliceCourse = await courseFor("alice");
    const bobCourse = await courseFor("bob");
    fake.script("teacher.notes", noteOut());
    expectOk(await svc.requestStudyNote("alice", aliceCourse, CONCEPT));
    expect(expectOk(await svc.getStudyNote("bob", bobCourse, CONCEPT))).toBeNull();
    const r = await svc.requestStudyNote("bob", bobCourse, CONCEPT);
    expect(r.ok).toBe(false);
  });

  test("export is stable across calls", async () => {
    const { svc, fake, develop, courseFor } = await harness();
    await develop("alice");
    const courseId = await courseFor("alice");
    fake.script("teacher.notes", noteOut());
    expectOk(await svc.requestStudyNote("alice", courseId, CONCEPT));
    const first = expectOk(await svc.exportStudyNote("alice", courseId, CONCEPT));
    const second = expectOk(await svc.exportStudyNote("alice", courseId, CONCEPT));
    expect(second.markdown).toBe(first.markdown);
    expect(first.title.includes("study notes")).toBe(true);
  });

  test("export with no stored note fails without spending budget", async () => {
    const { svc, fake, develop, courseFor } = await harness();
    await develop("alice");
    const r = await svc.exportStudyNote("alice", await courseFor("alice"), CONCEPT);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe("not_found");
    expect(fake.calls).toHaveLength(0);
  });
});

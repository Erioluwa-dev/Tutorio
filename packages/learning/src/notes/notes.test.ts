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
  setThinkingLevel,
  upsertStudentMisconception,
  getStudyNote,
  upsertStudyNote,
  user,
  type Db,
} from "@tutorio/db";
import { createTestDb } from "@tutorio/db/testing";
import { createLearningService } from "../index";
import { agentOutput, createFakeGateway } from "../test-support";
import type { LlmGateway, Result } from "../types";
import { makeDocx, makePdf } from "../materials/fixtures";
import { createMaterialsService } from "../materials/service";
import { createMemoryObjectStore } from "../materials/storage";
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
  const materials = createMaterialsService({ db, gateway: fake.gateway, now, store: createMemoryObjectStore() });
  return { db, fake, svc, develop, courseFor, attemptOn, materials, now };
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

  test("only the requesting student's real PDF passages can become citations", async () => {
    const { fake, svc, develop, courseFor, materials } = await harness();
    await develop("alice");
    const aliceCourse = await courseFor("alice");
    const bobCourse = await courseFor("bob");
    const first = "A base case ends recursive descent when no smaller problem is needed.";
    const second = "Checking the base case early prevents unnecessary recursive calls.";
    const mine = await materials.uploadMaterial("alice", aliceCourse, { name: "Week 4 notes.pdf", bytes: makePdf([first, second]) });
    const other = await materials.uploadMaterial("bob", bobCourse, {
      name: "Private.pdf",
      bytes: makePdf(["The base case notes from this private upload belong to the other student."]),
    });
    if (!mine.ok || !other.ok) throw new Error("upload failed");
    expect(mine.value.status).toBe("ready");
    expect(other.value.status).toBe("ready");

    fake.script("teacher.notes", noteOut({ key_ideas: ["Stop at a base case [1][99].", "Review the base case[99].", "Inspect `values[0]`.", "Use ```py\nVALUES[0]\n```."] }));
    const note = expectOk(await svc.requestStudyNote("alice", aliceCourse, CONCEPT));
    if (note.content.schemaVersion !== 2) throw new Error("expected a note with citation metadata");
    const prompt = fake.callsFor("teacher.notes")[0]?.user ?? "";
    expect(prompt).toContain('<<<DATA uploaded-notes>>>\n[1]');
    expect(prompt).not.toContain("Private.pdf");
    expect(fake.callsFor("teacher.notes")[0]?.system).toContain("backticks");
    expect(note.content.keyIdeas).toEqual(["Stop at a base case [1].", "Review the base case.", "Inspect `values[0]`.", "Use ```py\nVALUES[0]\n```."]);
    expect(note.content.citations).toMatchObject([{
      n: 1, uploadId: mine.value.id, fileName: "Week 4 notes.pdf", pageFrom: 1, pageTo: 2,
    }]);
  });

  test("a passage mapped to the concept comes before a lexical match in the same course", async () => {
    const { fake, svc, develop, courseFor, materials } = await harness();
    await develop("alice");
    const courseId = await courseFor("alice");
    const separateCourseId = await courseFor("alice");
    const lexical = await materials.uploadMaterial("alice", courseId, {
      name: "Lexical.docx", bytes: makeDocx(["A base case tells you to stop."]),
    });
    const separate = await materials.uploadMaterial("alice", separateCourseId, {
      name: "Separate.docx", bytes: makeDocx(["A base case illustration for a different course."]),
    });
    fake.script("material.map", { out: { mappings: [{ chunk: "c1", concepts: [CONCEPT] }], confidence: 0.9 } });
    const mapped = await materials.uploadMaterial("alice", courseId, {
      name: "Mapped.docx", bytes: makeDocx(["Stop once no more work remains."]),
    });
    if (!lexical.ok || !separate.ok || !mapped.ok) throw new Error("upload failed");
    expect(mapped.value.mappedChunkCount).toBe(1);
    fake.script("teacher.notes", noteOut({ key_ideas: ["Choose when to stop [1] [2]."] }));
    const note = expectOk(await svc.requestStudyNote("alice", courseId, CONCEPT));
    expect(note.content).toHaveProperty("citations", [
      expect.objectContaining({ uploadId: mapped.value.id, n: 1 }),
      expect.objectContaining({ uploadId: lexical.value.id, n: 2 }),
    ]);
    expect(fake.callsFor("teacher.notes")[0]?.user).not.toContain("Separate.docx");
  });

  test("sibling courses keep independent grounded notes and exports", async () => {
    const { fake, svc, develop, courseFor, materials } = await harness();
    await develop("alice");
    const first = await courseFor("alice");
    const second = await courseFor("alice");
    const upload = async (courseId: string, name: string) => materials.uploadMaterial("alice", courseId, {
      name, bytes: makeDocx(["A base case controls when recursion stops."]),
    });
    expect((await upload(first, "First notes.docx")).ok).toBe(true);
    expect((await upload(second, "Second notes.docx")).ok).toBe(true);
    fake.script("teacher.notes", noteOut({ key_ideas: ["First course explanation [1]."] }));
    const firstNote = expectOk(await svc.requestStudyNote("alice", first, CONCEPT));

    expect(expectOk(await svc.getStudyNote("alice", second, CONCEPT))).toBeNull();
    expect((await svc.exportStudyNote("alice", second, CONCEPT)).ok).toBe(false);
    expect(expectOk(await svc.getConceptMastery("alice", second, CONCEPT)).hasNotes).toBe(false);
    expect(await svc.reportContent("alice", { kind: "notes", courseId: second, conceptId: CONCEPT, reason: "other" }))
      .toMatchObject({ ok: false, error: { code: "not_found" } });

    fake.script("teacher.notes", noteOut({ key_ideas: ["Second course explanation [1]."] }));
    const secondNote = expectOk(await svc.requestStudyNote("alice", second, CONCEPT));
    expect(secondNote.id).not.toBe(firstNote.id);
    const firstExport = expectOk(await svc.exportStudyNote("alice", first, CONCEPT)).markdown;
    const secondExport = expectOk(await svc.exportStudyNote("alice", second, CONCEPT)).markdown;
    expect(firstExport).toContain("First notes.docx");
    expect(firstExport).not.toContain("Second notes.docx");
    expect(secondExport).toContain("Second notes.docx");
    expect(secondExport).not.toContain("First notes.docx");
  });

  test("a delayed older note build returns the newer rebuild after source deletion", async () => {
    const { db, now, fake, develop, courseFor, materials } = await harness();
    await develop("alice");
    const courseId = await courseFor("alice");
    const file = await materials.uploadMaterial("alice", courseId, {
      name: "Old notes.docx", bytes: makeDocx(["A base case controls when recursion stops."]),
    });
    if (!file.ok) throw new Error(file.error.message);
    let signalStarted = (): void => undefined;
    let unblock = (): void => undefined;
    const started = new Promise<void>((resolve) => { signalStarted = resolve; });
    const blocked = new Promise<void>((resolve) => { unblock = resolve; });
    const gateway: LlmGateway = {
      async call(input) {
        const reply = await fake.gateway.call(input);
        if (input.role === "teacher.notes" && fake.callsFor("teacher.notes").length === 1) {
          signalStarted();
          await blocked;
        }
        return reply;
      },
    };
    const service = createLearningService({ db, gateway, now });
    fake.script("teacher.notes",
      noteOut({ key_ideas: ["An earlier description [1]."] }),
      noteOut({ key_ideas: ["The latest description."] }),
    );
    const older = service.requestStudyNote("alice", courseId, CONCEPT);
    await started;
    try {
      expect((await materials.deleteMaterial("alice", file.value.id)).ok).toBe(true);
      const latest = expectOk(await service.regenerateStudyNote("alice", courseId, CONCEPT));
      unblock();
      const slow = expectOk(await older);
      expect(slow.id).toBe(latest.id);
      expect(slow.content.keyIdeas).toEqual(["The latest description."]);
      expect(slow.content).toHaveProperty("citations", []);
      expect(slow.outOfDate).toBe(false);
      const saved = expectOk(await service.getStudyNote("alice", courseId, CONCEPT));
      expect(saved?.content.keyIdeas).toEqual(latest.content.keyIdeas);
    } finally {
      unblock();
    }
  });

  test("a failed newer rebuild preserves an overlapping successful build and reports the failure", async () => {
    const { db, now, fake, develop, courseFor } = await harness();
    await develop("alice");
    const courseId = await courseFor("alice");
    const gate = () => {
      let signal = (): void => undefined;
      let release = (): void => undefined;
      const entered = new Promise<void>((resolve) => { signal = resolve; });
      const blocked = new Promise<void>((resolve) => { release = resolve; });
      return { signal, release, entered, blocked };
    };
    const gates = [gate(), gate()];
    const gateway: LlmGateway = {
      async call(input) {
        const reply = await fake.gateway.call(input);
        // Only the teacher call is gated: the planner call before it (A-010) fails at once and must not take a gate.
        const current = input.role === "teacher.notes" ? gates[fake.callsFor("teacher.notes").length - 1] : undefined;
        if (current !== undefined) {
          current.signal();
          await current.blocked;
        }
        return reply;
      },
    };
    const service = createLearningService({ db, gateway, now });
    fake.script("teacher.notes", noteOut({ key_ideas: ["The saved explanation."] }), "fail");
    const [first, second] = gates;
    if (first === undefined || second === undefined) throw new Error("missing build gate");
    const older = service.regenerateStudyNote("alice", courseId, CONCEPT);
    try {
      await first.entered;
      const newer = service.regenerateStudyNote("alice", courseId, CONCEPT);
      await second.entered;
      first.release();
      const written = expectOk(await older);
      second.release();
      expect(await newer).toMatchObject({ ok: false, error: { code: "generation_failed" } });
      const saved = expectOk(await service.getStudyNote("alice", courseId, CONCEPT));
      expect(saved?.id).toBe(written.id);
      expect(saved?.content.keyIdeas).toEqual(["The saved explanation."]);
      expect(saved?.content.fallback).toBe(false);
    } finally {
      first.release();
      second.release();
    }
  });

  test("deleting a source preserves the note and clears its citation in every read", async () => {
    const { fake, svc, develop, courseFor, materials } = await harness();
    await develop("alice");
    const courseId = await courseFor("alice");
    const upload = await materials.uploadMaterial("alice", courseId, {
      name: "Lecture.docx",
      bytes: makeDocx(["A base case determines when recursion should stop."]),
    });
    if (!upload.ok) throw new Error(upload.error.message);
    fake.script("teacher.notes", noteOut({ key_ideas: ["Recursion needs a stopping rule [1]."] }));
    const written = expectOk(await svc.requestStudyNote("alice", courseId, CONCEPT));
    const prior = expectOk(await svc.exportStudyNote("alice", courseId, CONCEPT));
    expect(prior.markdown).toContain("Lecture.docx, passage 1");
    expect((await materials.deleteMaterial("alice", upload.value.id)).ok).toBe(true);

    const next = expectOk(await svc.getStudyNote("alice", courseId, CONCEPT));
    const cached = expectOk(await svc.requestStudyNote("alice", courseId, CONCEPT));
    for (const current of [next, cached]) {
      expect(current?.id).toBe(written.id);
      expect(current?.content.tldr).toBe(written.content.tldr);
      expect(current?.content.keyIdeas).toEqual(["Recursion needs a stopping rule."]);
      expect(current?.content).toHaveProperty("citations", []);
      expect(current?.outOfDate).toBe(true);
    }
    const after = expectOk(await svc.exportStudyNote("alice", courseId, CONCEPT));
    expect(after.markdown).toContain("Recursion needs a stopping rule.");
    expect(after.markdown).not.toContain("Lecture.docx");
    expect(after.markdown).not.toContain("[1]");
    expect(fake.callsFor("teacher.notes")).toHaveLength(1);

    fake.script("teacher.notes", "fail");
    const failed = await svc.regenerateStudyNote("alice", courseId, CONCEPT);
    expect(failed).toMatchObject({ ok: false, error: { code: "generation_failed" } });
    const retained = expectOk(await svc.getStudyNote("alice", courseId, CONCEPT));
    expect(retained?.content.keyIdeas).toEqual(["Recursion needs a stopping rule."]);
    expect(retained?.content.fallback).toBe(false);
    expect(retained?.outOfDate).toBe(true);

    fake.script("teacher.notes", noteOut());
    expect(expectOk(await svc.regenerateStudyNote("alice", courseId, CONCEPT)).outOfDate).toBe(false);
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

  test("the planner, the writers and the editor write a note, and the existing checks still run on the editor's text", async () => {
    const { svc, fake, develop, courseFor } = await harness();
    await develop("alice");
    const leaked = transferQuestion().prompt;
    fake.script("notes.planner", { out: agentOutput({ sections: [
      { heading: "Stopping", covers: "when it stops", terms: ["base case"], notation: [] },
      { heading: "Repeating", covers: "how it repeats", terms: ["recursive call"], notation: [] },
    ] }) });
    fake.script("notes.writer", { out: agentOutput({ explanation: "Draft A", key_ideas: ["a"] }) }, { out: agentOutput({ explanation: "Draft B", key_ideas: ["b"] }) });
    fake.script("notes.editor", noteOut({ tldr: leaked }));
    const view = expectOk(await svc.requestStudyNote("alice", await courseFor("alice"), CONCEPT));
    expect(fake.callsFor("teacher.notes")).toHaveLength(0);
    expect(fake.callsFor("notes.editor")).toHaveLength(1);
    expect(view.content.tldr).not.toBe(leaked);
    expect(view.content.fallback).toBe(false);
  });

  test("the student's thinking level reaches every call that builds a note", async () => {
    const { db, svc, fake, develop, courseFor } = await harness();
    await develop("alice");
    expect(await setThinkingLevel(db, "alice", "low")).toBe(true);
    fake.script("teacher.notes", noteOut());
    expectOk(await svc.requestStudyNote("alice", await courseFor("alice"), CONCEPT));
    // The planner is unscripted and fails, so the single teacher call writes the note; both carry the level.
    expect(fake.callsFor("notes.planner").map((c) => c.thinkingLevel)).toEqual(["low"]);
    expect(fake.callsFor("teacher.notes").map((c) => c.thinkingLevel)).toEqual(["low"]);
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

  test("a saved version-1 note still opens and exports without a citation list", async () => {
    const { db, svc, fake, develop, courseFor } = await harness();
    await develop("alice");
    const courseId = await courseFor("alice");
    fake.script("teacher.notes", noteOut({ key_ideas: ["Use values[0] to read the first entry in [1]."] }));
    const built = expectOk(await svc.requestStudyNote("alice", courseId, CONCEPT));
    expect(built.content.keyIdeas).toEqual(["Use values[0] to read the first entry in [1]."]);
    const stored = await getStudyNote(db, "alice", CONCEPT, courseId);
    if (stored?.content.schemaVersion !== 2) throw new Error("test setup failed");
    const { citations: _citations, ...body } = stored.content;
    await upsertStudyNote(db, "alice", {
      conceptId: CONCEPT, groundedHash: stored.groundedHash, content: { ...body, schemaVersion: 1 },
    }, new Date());

    const legacyCourse = await courseFor("alice");
    const read = expectOk(await svc.getStudyNote("alice", legacyCourse, CONCEPT));
    expect(read?.content).toMatchObject({ schemaVersion: 1, tldr: "Base cases stop the recursion." });
    expect(read?.outOfDate).toBe(false);
    const exported = expectOk(await svc.exportStudyNote("alice", legacyCourse, CONCEPT));
    expect(exported.markdown).toContain("Base cases stop the recursion.");
    expect(exported.markdown).not.toContain("Uploaded sources");
    expect(fake.callsFor("teacher.notes")[0]?.user).not.toContain("uploaded-notes");
    expect(fake.callsFor("teacher.notes")).toHaveLength(1);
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

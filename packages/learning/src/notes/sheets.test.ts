import { expect, test } from "bun:test";
import { recursionCurriculum } from "@tutorio/content";
import { AI_NOTICE_TEXT, createSession as initialSession, type ModuleSheetContent } from "@tutorio/core";
import { createSession, enrolInModule, ensureModuleCourse, insertAgentRun, listModules, masteryRecord, recordAttempt, seedModules, setThinkingLevel, storeModuleMap, upsertModuleSheet, user } from "@tutorio/db";
import { createTestDb } from "@tutorio/db/testing";
import { DONT_KNOW_RESPONSE } from "../content";
import * as learning from "../index";
import { makeDocx } from "../materials/fixtures";
import { createMemoryObjectStore } from "../materials/storage";
import { agentOutput, createFakeGateway } from "../test-support";
import type { Result } from "../types";

const protectedAnswer = "42";
const protectedQuestionId = "bc-value-1";

function expectOk<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(result.error.code + " " + result.error.message);
  return result.value;
}

async function harness(hasMap = true) {
  const db = await createTestDb();
  for (const id of ["alice", "bob", "charlie"]) await db.insert(user).values({ id, name: id, email: id + "@example.test" });
  await seedModules(db, [{
    institution: "UNILAG", programme: "Computer Science", level: 100, semester: "first",
    code: "CSC111", title: "Recursion", topics: ["Base case", "Recursive calls"], domain: "programming",
  }]);
  const [mod] = await listModules(db, { institution: "UNILAG", level: 100, semester: "first" });
  if (mod === undefined) throw new Error("module not seeded");
  await enrolInModule(db, "alice", mod.id);
  await enrolInModule(db, "bob", mod.id);
  if (hasMap) {
    const questions = recursionCurriculum.questions.map((q) => ({ ...q }));
    const protectedItem = questions.find((q) => q.id === protectedQuestionId);
    if (protectedItem === undefined) throw new Error("missing fixture question");
    protectedItem.expected_answer = protectedAnswer;
    protectedItem.prompt = "What does the hiddenCounter function output for the secret inputs?";
    await storeModuleMap(db, {
      moduleId: mod.id,
      curriculum: { ...recursionCurriculum, questions },
      builtBy: "alice",
      builtFrom: { outline: true, notesFiles: 0, syllabusFiles: 0 },
      outlineTopics: new Map([["base-case", 1]]),
    });
  }
  const fake = createFakeGateway();
  const now = (): Date => new Date();
  const opts = { db, gateway: fake.gateway, now };
  const sheets = learning.createModuleSheetService(opts);
  const materials = learning.createMaterialsService({ ...opts, store: createMemoryObjectStore() });
  return { mod, db, fake, sheets, materials, opts };
}

const sheetOut = (result: Record<string, unknown> = {}) => ({ out: {
  result: {
    title: "Recursion summary",
    sections: [{ heading: "Review", points: [{ text: "Identify the stopping condition.", cite: [] }] }],
    self_check: [],
    ...result,
  },
  evidence: [],
  confidence: 0.9,
  identified_uncertainties: [],
  recommended_next_action: "",
} });

test("an enrolled student can build an uploaded-material summary before a concept map exists", async () => {
  const { mod, fake, sheets, materials } = await harness(false);
  const upload = await materials.uploadModuleMaterial("alice", mod.id, {
    name: "Lecture.docx", bytes: makeDocx(["Base cases give a recursive problem a place to stop."]),
  });
  if (!upload.ok) throw new Error(upload.error.message);
  fake.script("notes.sheet", sheetOut({
    sections: [{ heading: "Review", points: [{ text: "Identify where recursion stops.", cite: [1] }] }],
  }));
  const result = expectOk(await sheets.buildSheet("alice", mod.id, null));
  expect(result.content.citations[0]).toMatchObject({ uploadId: upload.value.id, passage: 1 });
});

test("a revision sheet cites valid passages and protects the key when a student skips the question", async () => {
  const { mod, db, fake, sheets, materials } = await harness();
  const courseId = await ensureModuleCourse(db, "alice", mod.id, recursionCurriculum.id);
  const session = await createSession(db, "alice", { courseId, targetConceptId: "base-case", state: initialSession("base-case") });
  if (session === null) throw new Error("test session not created");
  await recordAttempt(db, "alice", {
    sessionId: session.id, questionId: protectedQuestionId, conceptId: "base-case",
    response: DONT_KNOW_RESPONSE, outcome: "incorrect", gradedBy: "deterministic",
  });
  const own = await materials.uploadModuleMaterial("alice", mod.id, {
    name: "Lecture.docx", bytes: makeDocx(["A base case stops the repeated recursive calls."]),
  });
  const foreign = await materials.uploadModuleMaterial("bob", mod.id, {
    name: "Private.docx", bytes: makeDocx(["The base case key from this upload belongs to a different student."]),
  });
  if (!own.ok || !foreign.ok) throw new Error("upload failed");

  fake.script("notes.sheet", sheetOut({
      title: "Base case revision",
      sections: [{ heading: "Stopping recursion", points: [
        { text: "Use a stopping condition.", cite: [1, 99, 1] },
        { text: "The answer is " + protectedAnswer + ".", cite: [1] },
        { text: "42 is an even number.", cite: [] },
      ] }],
      self_check: ["Explain when to stop recursion."],
  }));
  const result = expectOk(await sheets.buildSheet("alice", mod.id, 1));
  expect(result.content.sections).toEqual([{
    heading: "Stopping recursion", points: [
      { text: "Use a stopping condition.", cite: [1] },
      { text: "42 is an even number.", cite: [] },
    ],
  }]);
  expect(result.content.citations).toMatchObject([{ n: 1, uploadId: own.value.id, passage: 1 }]);
  const prompt = fake.callsFor("notes.sheet")[0]?.user ?? "";
  expect(prompt).toContain("<<<DATA uploaded-notes>>>\n[1]");
  expect(prompt).not.toContain("Private.docx");
  expect(prompt).not.toContain(protectedAnswer);
  expect((await sheets.getSheet("charlie", mod.id, 1)).ok).toBe(false);
  expect(expectOk(await sheets.getSheet("bob", mod.id, 1))).toBeNull();
  const markdown = expectOk(await sheets.exportSheet("alice", mod.id, 1));
  expect(markdown.markdown).toContain("Lecture.docx, passage 1");
  expect(markdown.markdown.trimEnd().endsWith("_" + AI_NOTICE_TEXT + "_")).toBe(true);
});

test("a failed summary is stored as a fallback and retried, then retained as stale after upload deletion", async () => {
  const { mod, fake, sheets, materials } = await harness();
  const own = await materials.uploadModuleMaterial("alice", mod.id, {
    name: "Lecture.docx", bytes: makeDocx(["The base case stops recursion and the recursive step makes progress."]),
  });
  if (!own.ok) throw new Error(own.error.message);
  fake.script("notes.sheet", "fail");
  const fallback = expectOk(await sheets.buildSheet("alice", mod.id, null));
  expect(fallback.content.fallback).toBe(true);
  expect(expectOk(await sheets.getSheet("alice", mod.id, null))?.content).toEqual(fallback.content);

  fake.script("notes.sheet", sheetOut({
    sections: [{ heading: "Review", points: [{ text: "Check the stopping condition.", cite: [1] }] }],
  }));
  const written = expectOk(await sheets.buildSheet("alice", mod.id, null));
  expect(written.id).toBe(fallback.id);
  expect(written.content.fallback).toBe(false);
  expect(written.content.citations).toHaveLength(1);
  expect(expectOk(await sheets.buildSheet("alice", mod.id, null))).toEqual(written);
  expect(fake.callsFor("notes.sheet")).toHaveLength(2);

  expect((await materials.deleteMaterial("alice", own.value.id)).ok).toBe(true);
  const cached = expectOk(await sheets.buildSheet("alice", mod.id, null));
  expect(cached.id).toBe(written.id);
  expect(cached.outOfDate).toBe(true);
  expect(cached.content.citations).toEqual([]);
  expect(cached.content.sections[0]?.points[0]).toEqual({ text: "Check the stopping condition.", cite: [] });
  const exported = expectOk(await sheets.exportSheet("alice", mod.id, null));
  expect(exported.markdown).not.toContain("Lecture.docx");
  expect(exported.markdown).toContain("Check the stopping condition.");
  expect(fake.callsFor("notes.sheet")).toHaveLength(2);

  fake.script("notes.sheet", sheetOut({
    sections: [{ heading: "Review", points: [{ text: "The secret answer is " + protectedAnswer, cite: [] }] }],
  }));
  const rejected = await sheets.buildSheet("alice", mod.id, null, true);
  expect(rejected).toMatchObject({ ok: false, error: { code: "generation_failed" } });
  const retained = expectOk(await sheets.getSheet("alice", mod.id, null));
  expect(retained?.content).toEqual(cached.content);
  expect(retained?.outOfDate).toBe(true);
});

test("concept notes and sheets share the last daily reservation across concurrent builds", async () => {
  const { mod, db, fake, sheets, opts } = await harness();
  const courseId = await ensureModuleCourse(db, "alice", mod.id, recursionCurriculum.id);
  await db.insert(masteryRecord).values({ id: "alice-mastery", userId: "alice", conceptId: "base-case", state: "DEVELOPING" });
  const conceptNotes = learning.createLearningService(opts);
  for (let i = 0; i < 9; i++) {
    await insertAgentRun(db, { userId: "alice", traceId: "previous-" + String(i), role: i === 0 ? "notes.sheet" : "teacher.notes",
      provider: "test", model: "test", tier: "standard", status: "succeeded" });
  }
  fake.script("notes.sheet", sheetOut());
  fake.script("teacher.notes", { out: agentOutput({
    tldr: "Recursion stops at a base case.", key_ideas: ["Identify the stopping condition."],
    worked_example_prompt: "", worked_example_answer: "", worked_example_steps: [], source_question_id: "",
    pitfalls: [], try_next: "", visual: { kind: "none", title: "", source_question_id: "", nodes: [], edges: [], columns: [], rows: [], steps: [] },
  }) });
  const results = await Promise.all([
    conceptNotes.regenerateStudyNote("alice", courseId, "base-case"),
    sheets.buildSheet("alice", mod.id, null),
  ]);
  expect(results.filter((result) => result.ok)).toHaveLength(1);
  expect(results.map((result) => result.ok ? "built" : result.error.code).sort()).toEqual(["built", "notes_limit"]);
  expect(fake.callsFor("notes.sheet").length + fake.callsFor("teacher.notes").length).toBe(1);
});

test("an older sheet save returns the newer successful row", async () => {
  const { mod, db } = await harness(false);
  const key = { moduleId: mod.id, userId: "alice", outlineTopic: null };
  const content: ModuleSheetContent = { title: "New summary", sections: [], selfCheck: [], citations: [], fallback: false };
  const now = new Date();
  const current = await upsertModuleSheet(db, key, { content, groundedHash: "new", buildOrder: 2, traceId: null }, now);
  const older = await upsertModuleSheet(db, key, {
    content: { ...content, title: "Older summary" }, groundedHash: "old", buildOrder: 1, traceId: null,
  }, now);
  expect(older).toEqual(current);
});

test("a summary sheet carries the student's thinking level to the model call", async () => {
  const { mod, db, fake, sheets } = await harness();
  expect(await setThinkingLevel(db, "alice", "high")).toBe(true);
  fake.script("notes.sheet", sheetOut());
  expectOk(await sheets.buildSheet("alice", mod.id, null));
  expect(fake.callsFor("notes.sheet").map((c) => c.thinkingLevel)).toEqual(["high"]);
});

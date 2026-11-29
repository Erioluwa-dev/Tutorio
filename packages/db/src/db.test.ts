import { beforeAll, describe, expect, test } from "bun:test";
import { recursionCurriculum } from "@tutorio/content";
import { computeMastery, createSession as newSessionState, transition } from "@tutorio/core";
import {
  addCurriculumAliases,
  appendQuestions,
  applyMasteryResult,
  createCurriculumIfAbsent,
  decideReview,
  findCurriculumSlugByAlias,
  createCourse,
  createSession,
  getMasteryRecord,
  getSession,
  insertFactCard,
  listFactCardsBySyllabus,
  listMasteryAttempts,
  listMasteryEvents,
  listPendingReviews,
  listQuestionIdsByTemplate,
  listRetiredTemplateIds,
  loadCurriculum,
  queueEntailmentReview,
  recordAttempt,
  recordHintEvent,
  retireTemplate,
  saveSessionState,
  seedCurriculum,
  insertAgentRun,
  insertRecommendation,
  upsertTemplate,
  user,
  type Db,
} from "./index";
import { eq } from "drizzle-orm";
import { question } from "./schema";
import { createTestDb } from "./testing";

const NOW = new Date("2026-01-01T00:00:00Z");
const at = (m: number): Date => new Date(NOW.getTime() + m * 60_000);

async function addUser(db: Db, id: string): Promise<void> {
  await db.insert(user).values({ id, name: id, email: `${id}@example.com` });
}

async function setup(): Promise<{ db: Db; sessionId: string; courseId: string }> {
  const db = await createTestDb();
  await seedCurriculum(db, recursionCurriculum);
  await addUser(db, "alice");
  await addUser(db, "bob");
  const course = await createCourse(db, "alice", { curriculumId: recursionCurriculum.id, selfReportedConfidence: "low" });
  const s = await createSession(db, "alice", { courseId: course.id, targetConceptId: "base-case", state: newSessionState("base-case") });
  if (s === null) throw new Error("session not created");
  return { db, sessionId: s.id, courseId: course.id };
}

function questionFor(conceptId: string, transfer: boolean, skip: string[] = []): string {
  const q = recursionCurriculum.questions.find(
    (x) => x.concept_ids.includes(conceptId) && x.is_transfer === transfer && !skip.includes(x.variant_group),
  );
  if (q === undefined) throw new Error("no question");
  return q.id;
}

describe("curriculum", () => {
  test("seed + load round-trips exactly and seeding is idempotent", async () => {
    const db = await createTestDb();
    await seedCurriculum(db, recursionCurriculum);
    await seedCurriculum(db, recursionCurriculum);
    expect(await loadCurriculum(db, recursionCurriculum.slug)).toEqual(recursionCurriculum);
    expect(await loadCurriculum(db, "nope")).toBeNull();
  });

  test("a C code question keeps its language, stdin and virtual files; existing questions stay Python (E-018)", async () => {
    const db = await createTestDb();
    const first = recursionCurriculum.questions[0];
    if (first === undefined) throw new Error("no question");
    const cQuestion = { ...first, id: "c-sum", variant_group: "c-sum", answer_type: "code" as const, expected_answer: "30", language: "c" as const, code_input: "10 20\n", code_files: { "data.txt": "1 2" } };
    const withC = { ...recursionCurriculum, questions: [...recursionCurriculum.questions, cQuestion] };
    await seedCurriculum(db, withC);
    const loaded = await loadCurriculum(db, withC.slug);
    expect(loaded?.questions.find((q) => q.id === "c-sum")).toEqual(cQuestion);
    // A question with no language is stored as python and loads back without one.
    expect(loaded?.questions.find((q) => q.id === first.id)).toEqual(first);
    const rows = await db.select({ id: question.id, language: question.language }).from(question).where(eq(question.curriculumId, withC.id));
    expect(rows.find((r) => r.id === "c-sum")?.language).toBe("c");
    expect(rows.find((r) => r.id === first.id)?.language).toBe("python");
  });

  test("re-seeding preserves a human-verified authored key and its weighted marking data", async () => {
    const db = await createTestDb();
    await seedCurriculum(db, recursionCurriculum);
    const original = recursionCurriculum.questions[0];
    if (original === undefined) throw new Error("no question");
    const marking = { points: [{ id: "correct", marks: 3, description: "Correct result" }], partial_min: 1 };
    await db.update(question).set({
      expectedAnswer: "human answer", keyStatus: "verified", keyVersion: 4, keyRule: "human.verify",
      keyUpdatedAt: at(10), keyMarking: marking,
    }).where(eq(question.id, original.id));
    const edited = { ...recursionCurriculum, questions: recursionCurriculum.questions.map((q) =>
      q.id === original.id ? { ...q, prompt: `${q.prompt} (reseeded)`, expected_answer: "seed answer" } : q) };
    await seedCurriculum(db, edited);
    const [row] = await db.select().from(question).where(eq(question.id, original.id));
    expect(row).toMatchObject({ expectedAnswer: "human answer", keyStatus: "verified", keyVersion: 4, keyRule: "human.verify", keyMarking: marking });
    expect(row?.keyUpdatedAt).toEqual(at(10));
  });

  test("re-seeding edited content keeps questions that students have attempted", async () => {
    const { db, sessionId } = await setup();
    const questionId = questionFor("base-case", false);
    await recordAttempt(db, "alice", { sessionId, questionId, conceptId: "base-case", response: "a", outcome: "correct", gradedBy: "deterministic" });
    const edited = {
      ...recursionCurriculum,
      version: "0.1.1",
      questions: recursionCurriculum.questions.map((q) => (q.id === questionId ? { ...q, prompt: `${q.prompt} (edited)` } : q)),
    };
    await seedCurriculum(db, edited);
    expect(await loadCurriculum(db, edited.slug)).toEqual(edited);
  });

  test("removing a question that has attempts fails instead of orphaning evidence", async () => {
    const { db, sessionId } = await setup();
    const questionId = questionFor("base-case", false);
    await recordAttempt(db, "alice", { sessionId, questionId, conceptId: "base-case", response: "a", outcome: "correct", gradedBy: "deterministic" });
    const removed = { ...recursionCurriculum, questions: recursionCurriculum.questions.filter((q) => q.id !== questionId) };
    let failed = false;
    try {
      await seedCurriculum(db, removed);
    } catch {
      failed = true;
    }
    expect(failed).toBe(true);
    expect(await loadCurriculum(db, recursionCurriculum.slug)).toEqual(recursionCurriculum);
  });
});

describe("user isolation", () => {
  let ctx: Awaited<ReturnType<typeof setup>>;
  beforeAll(async () => {
    ctx = await setup();
    await recordAttempt(ctx.db, "alice", {
      sessionId: ctx.sessionId,
      questionId: questionFor("base-case", false),
      conceptId: "base-case",
      response: "a",
      outcome: "correct",
      gradedBy: "deterministic",
    });
    await applyMasteryResult(
      ctx.db,
      "alice",
      "base-case",
      { state: "DEVELOPING", event: { from_state: "UNKNOWN", to_state: "DEVELOPING", rule: "r", evidence_attempt_ids: [] } },
      NOW,
    );
  });

  test("other user sees nothing", async () => {
    expect(await getSession(ctx.db, "bob", ctx.sessionId)).toBeNull();
    expect(await listMasteryAttempts(ctx.db, "bob", "base-case")).toEqual([]);
    expect(await getMasteryRecord(ctx.db, "bob", "base-case")).toBeNull();
    expect(await listMasteryEvents(ctx.db, "bob", "base-case")).toEqual([]);
  });

  test("other user cannot write into someone else's session or course", async () => {
    const st = newSessionState("base-case");
    expect(await saveSessionState(ctx.db, "bob", ctx.sessionId, 0, st)).toEqual({ ok: false, reason: "not_found" });
    expect(await createSession(ctx.db, "bob", { courseId: ctx.courseId, targetConceptId: "base-case", state: st })).toBeNull();
    const input = {
      sessionId: ctx.sessionId, questionId: questionFor("base-case", false), conceptId: "base-case",
      response: "x", outcome: "incorrect" as const, gradedBy: "deterministic" as const,
    };
    expect(await recordAttempt(ctx.db, "bob", input)).toBeNull();
    expect(await recordHintEvent(ctx.db, "bob", { sessionId: ctx.sessionId, questionId: input.questionId, level: 1, content: "h" })).toBeNull();
  });

  test("owner still sees their data", async () => {
    expect((await listMasteryAttempts(ctx.db, "alice", "base-case")).length).toBe(1);
    expect((await getMasteryRecord(ctx.db, "alice", "base-case"))?.state).toBe("DEVELOPING");
  });
});

describe("session concurrency", () => {
  test("round-trips state and rejects stale writes", async () => {
    const { db, sessionId } = await setup();
    const first = await getSession(db, "alice", sessionId);
    if (first === null) throw new Error("missing");
    expect(first.state).toEqual(newSessionState("base-case"));
    const next = transition(first.state, { type: "start_diagnostic" });
    if (!next.ok) throw new Error(next.error);

    expect(await saveSessionState(db, "alice", sessionId, first.version, next.state)).toEqual({ ok: true, version: 1 });
    // Replaying the same write with the old version must not apply twice.
    expect(await saveSessionState(db, "alice", sessionId, first.version, next.state)).toEqual({ ok: false, reason: "stale" });
    const after = await getSession(db, "alice", sessionId);
    expect(after?.state.status).toBe("DIAGNOSTIC");
    expect(after?.version).toBe(1);
  });
});

describe("mastery", () => {
  test("applyMasteryResult is a no-op without an event", async () => {
    const { db } = await setup();
    expect(await applyMasteryResult(db, "alice", "base-case", { state: "UNKNOWN", event: null }, NOW)).toBe(false);
    expect(await getMasteryRecord(db, "alice", "base-case")).toBeNull();
    expect(await listMasteryEvents(db, "alice", "base-case")).toEqual([]);
  });

  test("REGRESSED records regressed_at and recovery clears it", async () => {
    const { db } = await setup();
    const ev = (from: "UNKNOWN" | "PROFICIENT" | "REGRESSED", to: "PROFICIENT" | "REGRESSED") => ({
      state: to,
      event: { from_state: from, to_state: to, rule: "t", evidence_attempt_ids: [] },
    });
    await applyMasteryResult(db, "alice", "base-case", ev("UNKNOWN", "PROFICIENT"), at(1));
    await applyMasteryResult(db, "alice", "base-case", ev("PROFICIENT", "REGRESSED"), at(2));
    const regressed = await getMasteryRecord(db, "alice", "base-case");
    expect(regressed?.state).toBe("REGRESSED");
    expect(regressed?.regressedAt).toEqual(at(2));
    await applyMasteryResult(db, "alice", "base-case", ev("REGRESSED", "PROFICIENT"), at(3));
    expect((await getMasteryRecord(db, "alice", "base-case"))?.regressedAt).toBeNull();
    expect((await listMasteryEvents(db, "alice", "base-case")).map((e) => e.toState)).toEqual(["PROFICIENT", "REGRESSED", "PROFICIENT"]);
  });

  test("failed event insert rolls back the record update", async () => {
    const { db } = await setup();
    // Unknown concept violates the FK on the record insert, so nothing may persist.
    const bad = { state: "DEVELOPING" as const, event: { from_state: "UNKNOWN" as const, to_state: "DEVELOPING" as const, rule: "r", evidence_attempt_ids: [] } };
    const failure = await applyMasteryResult(db, "alice", "no-such-concept", bad, NOW).then(
      () => null,
      (e: unknown) => e,
    );
    expect(failure).toBeInstanceOf(Error);
    expect(await listMasteryEvents(db, "alice", "no-such-concept")).toEqual([]);
  });

  test("end to end: stored attempts -> computeMastery -> PROFICIENT with cited evidence", async () => {
    const { db, sessionId } = await setup();
    // A wrong first try, then a correct retry in another variant group, then a transfer item.
    const q1 = questionFor("base-case", false);
    const g1 = recursionCurriculum.questions.find((q) => q.id === q1)?.variant_group ?? "";
    const q2 = questionFor("base-case", false, [g1]);
    const q3 = questionFor("base-case", true);
    const ids: string[] = [];
    for (const [i, [questionId, outcome]] of ([[q1, "incorrect"], [q2, "correct"], [q3, "correct"]] as const).entries()) {
      const a = await recordAttempt(db, "alice", {
        sessionId, questionId, conceptId: "base-case", response: "r", outcome, gradedBy: "deterministic", createdAt: at(i),
      });
      if (a === null) throw new Error("attempt not recorded");
      ids.push(a.id);
    }
    const attempts = await listMasteryAttempts(db, "alice", "base-case");
    expect(attempts.map((a) => a.id)).toEqual(ids);

    const result = computeMastery({ concept_id: "base-case", current_state: "UNKNOWN", taught: true, attempts });
    expect(result.state).toBe("PROFICIENT");
    expect(await applyMasteryResult(db, "alice", "base-case", result, at(10), attempts.length)).toBe(true);

    const rec = await getMasteryRecord(db, "alice", "base-case");
    expect(rec?.state).toBe("PROFICIENT");
    expect(rec?.evidenceCount).toBe(3);
    const events = await listMasteryEvents(db, "alice", "base-case");
    expect(events.length).toBe(1);
    const cited = events[0]?.evidenceAttemptIds ?? [];
    expect(cited.length).toBeGreaterThan(0);
    for (const id of cited) expect(ids).toContain(id);
    expect(cited).toContain(ids[2] ?? "");
  });
});

describe("telemetry", () => {
  test("recommendation and agent_run inserts", async () => {
    const { db, sessionId } = await setup();
    const r = await insertRecommendation(db, "alice", { sessionId, conceptId: "base-case", action: "practice", reason: "why", priority: 1 });
    expect(r.userId).toBe("alice");
    const run = await insertAgentRun(db, {
      sessionId, userId: "alice", traceId: "t1", role: "tutor", tier: "fast", provider: "p", model: "m",
      status: "succeeded", output: { ok: true }, confidence: 0.9, latencyMs: 12, tokensIn: 10, tokensOut: 5, costEstimate: 0.001,
    });
    expect(run.traceId).toBe("t1");
  });
});

describe("generated courses", () => {
  const generated = (title: string): typeof recursionCurriculum => ({
    ...recursionCurriculum,
    id: "cur-gen-x",
    slug: "gen-x",
    title,
    status: "generated",
    generation: { domain: "programming", topic: "recursion", goal: "class", level: "beginner" },
    concepts: recursionCurriculum.concepts.map((c) => ({ ...c, id: `gen-x--${c.id}`, curriculum_id: "cur-gen-x", prerequisite_concept_ids: c.prerequisite_concept_ids.map((p) => `gen-x--${p}`) })),
    questions: recursionCurriculum.questions.map((q) => ({ ...q, id: `gen-x--${q.id}`, concept_ids: q.concept_ids.map((c) => `gen-x--${c}`), source: "generated" as const })),
    misconceptions: [],
  });

  test("the first stored course wins; a later create for the same slug changes nothing", async () => {
    const { db } = await setup();
    expect(await createCurriculumIfAbsent(db, generated("First"), "alice")).toBe(true);
    expect(await createCurriculumIfAbsent(db, generated("Second"), "bob")).toBe(false);
    const stored = await loadCurriculum(db, "gen-x");
    expect(stored?.title).toBe("First");
    expect(stored?.questions.every((q) => q.source === "generated")).toBe(true);
    expect(stored?.questions).toHaveLength(recursionCurriculum.questions.length);
  });

  test("the generation context round-trips, and appended questions land after the existing ones", async () => {
    const { db } = await setup();
    await createCurriculumIfAbsent(db, generated("First"), "alice");
    expect((await loadCurriculum(db, "gen-x"))?.generation).toEqual({ domain: "programming", topic: "recursion", goal: "class", level: "beginner" });
    const base = recursionCurriculum.questions[0];
    if (base === undefined) throw new Error("no question");
    const extra = { ...base, id: "gen-x--extra-1", concept_ids: ["gen-x--base-case"], variant_group: "gen-x--extra-1", source: "generated" as const };
    expect(await appendQuestions(db, "cur-gen-x", [extra])).toBe(1);
    expect(await appendQuestions(db, "cur-gen-x", [extra])).toBe(0);
    const stored = await loadCurriculum(db, "gen-x");
    expect(stored?.questions.at(-1)?.id).toBe("gen-x--extra-1");
    expect(stored?.questions).toHaveLength(recursionCurriculum.questions.length + 1);
  });

  test("aliases resolve to the course and the first alias for a key wins", async () => {
    const { db } = await setup();
    await createCurriculumIfAbsent(db, generated("First"), "alice");
    await addCurriculumAliases(db, "cur-gen-x", ["loops|exam|beginner", "loops|exam|beginner", "python loops|exam|beginner"]);
    await addCurriculumAliases(db, recursionCurriculum.id, ["loops|exam|beginner"]);
    expect(await findCurriculumSlugByAlias(db, "loops|exam|beginner")).toBe("gen-x");
    expect(await findCurriculumSlugByAlias(db, "python loops|exam|beginner")).toBe("gen-x");
    expect(await findCurriculumSlugByAlias(db, "unknown")).toBeNull();
  });
});

describe("question templates", () => {
  const body = { id: "minus-itself", version: 1, answer: { expr: "a - a" } };

  test("the same body upserts to one confirmed row; a different body gets its own", async () => {
    const db = await createTestDb();
    const first = await upsertTemplate(db, body);
    expect(first.created).toBe(true);
    expect(first.status).toBe("confirmed");
    const second = await upsertTemplate(db, { answer: { expr: "a - a" }, version: 1, id: "minus-itself" });
    expect(second.created).toBe(false);
    expect(second.id).toBe(first.id);
    const other = await upsertTemplate(db, { id: "other", version: 1 });
    expect(other.id).not.toBe(first.id);
  });

  test("retire flips status and lists the template as retired; unknown ids return false", async () => {
    const db = await createTestDb();
    const row = await upsertTemplate(db, body);
    expect(await listRetiredTemplateIds(db)).toEqual([]);
    expect(await retireTemplate(db, row.id)).toBe(true);
    expect(await listRetiredTemplateIds(db)).toEqual([row.id]);
    expect(await retireTemplate(db, "no-such-template")).toBe(false);
  });

  test("linked questions are found by template and round-trip their template_id", async () => {
    const db = await createTestDb();
    await seedCurriculum(db, recursionCurriculum);
    const row = await upsertTemplate(db, body);
    const base = recursionCurriculum.questions[0];
    if (base === undefined) throw new Error("no question");
    const linked = { ...base, id: "tpl-q-1", variant_group: "tpl-q-1", template_id: row.id, params: { seed: 7, values: { a: 5 } } };
    expect(await appendQuestions(db, recursionCurriculum.id, [linked])).toBe(1);
    expect(await listQuestionIdsByTemplate(db, row.id)).toEqual(["tpl-q-1"]);
    expect(await listQuestionIdsByTemplate(db, "no-such-template")).toEqual([]);
    const stored = await loadCurriculum(db, recursionCurriculum.slug);
    expect(stored?.questions.find((q) => q.id === "tpl-q-1")?.template_id).toBe(row.id);
    expect(stored?.questions.find((q) => q.id === "tpl-q-1")?.params).toEqual({ seed: 7, values: { a: 5 } });
  });
});

describe("fact cards and the entailment review queue", () => {
  test("cards accumulate versions under one syllabus code", async () => {
    const db = await createTestDb();
    await insertFactCard(db, { syllabusCode: "WAEC-PHY-01", subject: "physics", text: "Speed is distance over time." });
    await insertFactCard(db, { syllabusCode: "WAEC-PHY-01", subject: "physics", text: "Speed is distance over time.", version: "2" });
    const cards = await listFactCardsBySyllabus(db, "WAEC-PHY-01");
    expect(cards.map((c) => c.version)).toEqual(["1", "2"]);
    expect(await listFactCardsBySyllabus(db, "WAEC-UNKNOWN")).toEqual([]);
  });

  test("one pair queues once; decisions are final and drain the pending queue", async () => {
    const db = await createTestDb();
    await seedCurriculum(db, recursionCurriculum);
    const card = await insertFactCard(db, { syllabusCode: "WAEC-BIO-01", subject: "biology", text: "Mitochondria release energy." });
    const qid = recursionCurriculum.questions[0]?.id ?? "";
    const first = await queueEntailmentReview(db, card.id, qid);
    expect(first.status).toBe("pending");
    expect((await queueEntailmentReview(db, card.id, qid)).id).toBe(first.id);
    expect(await listPendingReviews(db)).toHaveLength(1);
    expect(await decideReview(db, first.id, { status: "accepted", reviewer: "teacher-ada" })).toBe(true);
    expect(await listPendingReviews(db)).toHaveLength(0);
    expect(await decideReview(db, first.id, { status: "rejected", reviewer: "teacher-ada" })).toBe(false);
    expect(await decideReview(db, "no-such-review", { status: "accepted", reviewer: "x" })).toBe(false);
  });
});

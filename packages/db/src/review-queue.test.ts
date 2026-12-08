import { eq } from "drizzle-orm";
import { expect, test } from "bun:test";
import { recursionCurriculum } from "@tutorio/content";
import { addKeyEvidence, attempt, curriculum, listKeyEvidence, materialUpload, module, pastQuestion, pastQuestionContribution, question, questionStem, seedCurriculum, submitQuestionReport, user, type Db } from "./index";
import { getKeyReviewItem, listKeyReviewQueue } from "./repo/review-queue";
import { createTestDb } from "./testing";

const localPhone = "0803 123 4567";
const regroupedPhone = "080 3123 4567";
const t0 = new Date("2026-11-25T12:00:00Z");
const t1 = new Date("2026-11-25T13:00:00Z");
const t2 = new Date("2026-11-25T14:00:00Z");
const scope = { kind: "scoped", institution: "UNILAG", moduleCodes: ["MTH101"] } as const;
const legacy = recursionCurriculum.questions[0];
if (legacy === undefined) throw new Error("Fixture needs an authored question");

async function extracted(db: Db, id: string, moduleId: string, opts: Partial<typeof pastQuestion.$inferInsert> = {}) {
  await db.insert(question).values({
    id, curriculumId: recursionCurriculum.id, conceptIds: ["base-case"], variantGroup: id, difficulty: 2,
    answerType: "exact_value", prompt: "x".repeat(220), isTransfer: false, source: "past_paper", position: 100, keyStatus: "proposed",
  });
  await db.insert(pastQuestion).values({
    questionId: id, moduleId, sourceKind: "past_paper", itemType: "exact_value", keyClass: "closed", number: "3b",
    fingerprint: id, simhash: "0", numberTokens: "", year: 2022, confirmedAt: t0, createdAt: t0, ...opts,
  });
}

test("returns scoped, impact-sorted queue rows and anonymized evidence and reports", async () => {
  const db = await createTestDb();
  await seedCurriculum(db, recursionCurriculum);
  const moduleSeed = { programme: "CS", level: 100, semester: "first", title: "Maths", topics: [], domain: "math" } as const;
  await db.insert(module).values([
    { ...moduleSeed, topics: [], id: "module-1", institution: "UNILAG", code: "MTH101" },
    { ...moduleSeed, topics: [], id: "module-2", institution: "UNILAG", code: "MTH102" },
    { ...moduleSeed, topics: [], id: "module-3", institution: "UNIBEN", code: "MTH101" },
  ]);
  await db.insert(user).values([
    { id: "up-user", name: "Ada Uploader", email: "uploader@example.com" },
    { id: "report-user", name: "Bola Reporter", email: "reporter@example.com" },
  ]);
  await db.insert(materialUpload).values({
    id: "secret-upload", userId: "up-user", moduleId: "module-1", kind: "past_paper", fileName: "Ada-candidate.pdf",
    mimeType: "application/pdf", sizeBytes: 1, storageKey: "student-private-file", status: "ready",
  });
  await db.insert(questionStem).values({ id: "stem-1", moduleId: "module-1", text: "Consider these equations from Bola Reporter at " + localPhone + "." });
  await extracted(db, "impact", "module-1", { stemId: "stem-1" });
  await db.update(question).set({ prompt: "Ada Uploader at " + regroupedPhone + " set this question. " + "x".repeat(220), options: [{ id: "a", text: "Ada Uploader suggested this option at " + localPhone }] }).where(eq(question.id, "impact"));
  await extracted(db, "older", "module-1");
  await extracted(db, "newer", "module-1");
  await extracted(db, "alias", "module-1", { aliasOf: "impact" });
  await extracted(db, "draft", "module-1", { confirmedAt: null });
  await extracted(db, "scrubbed", "module-1", { scrubbedAt: t0 });
  await extracted(db, "other-code", "module-2");
  await extracted(db, "other-institution", "module-3");
  await db.insert(pastQuestionContribution).values([
    { id: "c1", questionId: "impact", number: "3b", userId: "up-user", uploadId: "secret-upload" },
    { id: "c2", questionId: "older", number: "3b", userId: "up-user" },
    { id: "c3", questionId: "newer", number: "3b", userId: "up-user" },
  ]);
  await db.insert(attempt).values([
    { id: "a1", questionId: "impact", userId: "up-user", conceptId: "base-case", response: "private answer", outcome: "incorrect", mode: "past_paper", gradedBy: "deterministic" },
    { id: "a2", questionId: "alias", userId: "report-user", conceptId: "base-case", response: "private answer", outcome: "incorrect", mode: "past_paper", gradedBy: "deterministic" },
  ]);
  const value = { kind: "answer", answer: "6" } as const;
  await addKeyEvidence(db, { questionId: "older", source: "solve", provider: "solver", verdict: "proposes", value }, t0);
  await addKeyEvidence(db, { questionId: "newer", source: "solve", provider: "solver", verdict: "proposes", value }, t1);
  await addKeyEvidence(db, {
    questionId: "impact", source: "mark_scheme", verdict: "proposes", value: { kind: "answer", answer: "Ada Uploader at " + localPhone + " computed 6" }, uploadId: "secret-upload",
    model: "hidden-model", traceId: "hidden-trace",
    note: "Ada Uploader sent Ada-candidate.pdf from uploader@example.com. Check the leading coefficient.",
  }, t2);
  await addKeyEvidence(db, { questionId: "impact", source: "ai_marking_points", verdict: "proposes", value: { kind: "marking", scheme: { points: [{ id: "p1", description: "Explain Bola Reporter's derivation from " + regroupedPhone, marks: 1 }], partial_min: 1 } } }, t2);
  const limit = { perDay: 10, since: t0 };
  await submitQuestionReport(db, "report-user", {
    questionId: "impact", sessionId: null, reason: "wrong_answer",
    note: "Bola Reporter (report-user) can be reached at reporter@example.com or +234 800 123 4567. Call " + localPhone + ". Six has the wrong sign.",
  }, limit, t2);
  await submitQuestionReport(db, "up-user", { questionId: legacy.id, sessionId: null, reason: "wrong_answer", note: null }, limit, t2);

  const queue = await listKeyReviewQueue(db, scope, { limit: 10, offset: 0 });
  expect(queue.map(({ questionId, studentsAffected }) => [questionId, studentsAffected])).toEqual([["impact", 2], ["older", 1], ["newer", 1]]);
  expect(queue[0]).toEqual({
    questionId: "impact", module: { institution: "UNILAG", code: "MTH101" }, number: "3b", year: 2022,
    status: "disputed", preview: ("[redacted] at [redacted] set this question. " + "x".repeat(220)).slice(0, 200), studentsAffected: 2, lastEvidenceAt: t2,
  });
  expect((await listKeyReviewQueue(db, scope, { limit: 1, offset: 1 })).map((item) => item.questionId)).toEqual(["older"]);
  const allIds = (await listKeyReviewQueue(db, { kind: "all" }, { limit: 10, offset: 0 })).map((item) => item.questionId);
  for (const visible of [legacy.id, "other-code", "other-institution"]) expect(allIds).toContain(visible);
  for (const outside of [legacy.id, "other-code", "other-institution", "alias", "scrubbed", "draft"]) {
    expect(await getKeyReviewItem(db, outside, scope)).toBeNull();
  }
  const detail = await getKeyReviewItem(db, "impact", scope);
  expect(detail).toMatchObject({
    stem: "Consider these equations from [redacted] at [redacted].", status: "disputed", rule: "report.open",
    expectedAnswer: "[redacted] at [redacted] computed 6",
    options: [{ id: "a", text: "[redacted] suggested this option at [redacted]" }],
    reports: [{ reason: "wrong_answer" }],
  });
  expect(detail?.evidence.find((row) => row.label === "Mark scheme")?.value).toEqual({ kind: "answer", answer: "[redacted] at [redacted] computed 6" });
  expect(detail?.evidence.find((row) => row.label === "AI marking points")?.value)
    .toMatchObject({ kind: "marking", scheme: { points: [{ description: "Explain [redacted]'s derivation from [redacted]" }] } });
  expect(detail?.evidence.find((row) => row.label === "Mark scheme")?.note).toContain("Check the leading coefficient.");
  expect(detail?.reports[0]?.note).toContain("Six has the wrong sign.");
  const raw = await listKeyEvidence(db, "impact");
  expect(raw.find((row) => row.source === "mark_scheme")?.answer).toBe("Ada Uploader at " + localPhone + " computed 6");
  const serialized = JSON.stringify(detail);
  for (const secret of ["userId", "actorId", "uploadId", "Ada Uploader", "Bola Reporter", "report-user", "example.com",
    "+234", localPhone, regroupedPhone, "Ada-candidate.pdf", "secret-upload", "hidden-model", "hidden-trace", "private answer"]) {
    expect(serialized).not.toContain(secret);
  }
});

test("a proposed question in a student's private overlay curriculum is not in the staff review queue (D-42)", async () => {
  const db = await createTestDb();
  await seedCurriculum(db, recursionCurriculum);
  await db.insert(user).values({ id: "alice", name: "Alice", email: "alice@example.com" });
  await db.insert(curriculum).values({ id: "ovl-alice", slug: "ovl-alice", title: "Your extra topics", version: "1", status: "generated", ownerUserId: "alice" });
  const row = { conceptIds: ["base-case"], difficulty: 2, answerType: "exact_value" as const, prompt: "What is 1 + 2?", isTransfer: false, source: "generated" as const, position: 100, keyStatus: "proposed" as const };
  await db.insert(question).values([
    { ...row, id: "shared-proposed", curriculumId: recursionCurriculum.id, variantGroup: "shared-proposed" },
    { ...row, id: "overlay-proposed", curriculumId: "ovl-alice", variantGroup: "overlay-proposed" },
  ]);
  const ids = (await listKeyReviewQueue(db, { kind: "all" }, { limit: 10, offset: 0 })).map((item) => item.questionId);
  // The shared one is the control: it proves the queue lists generated proposals at all.
  expect(ids).toContain("shared-proposed");
  expect(ids).not.toContain("overlay-proposed");
});

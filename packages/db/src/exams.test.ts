import { expect, test } from "bun:test";
import { listExamProposals, listExams, proposeExam, confirmExamProposal, upsertExam } from "./repo/exams";
import { materialUpload, module, moduleEnrolment, user } from "./schema";
import { createTestDb } from "./testing";

test("exam proposals are owner scoped and confirmation/replacement leaves one active date", async () => {
  const db = await createTestDb();
  await db.insert(user).values([{ id: "student-a", name: "A", email: "a@example.test" }, { id: "student-b", name: "B", email: "b@example.test" }]);
  await db.insert(module).values({ id: "mod", institution: "UNILAG", programme: "CS", level: 100, semester: "first", code: "CSC103", title: "Programming", units: 3, kind: "compulsory", topics: [], domain: "programming" });
  await db.insert(moduleEnrolment).values([{ id: "enrol-a", userId: "student-a", moduleId: "mod" }, { id: "enrol-b", userId: "student-b", moduleId: "mod" }]);
  await db.insert(materialUpload).values({ id: "timetable-a", userId: "student-a", moduleId: "mod", kind: "timetable", fileName: "schedule.pdf", mimeType: "application/pdf", sizeBytes: 1, storageKey: "a", status: "ready" });
  const first = await proposeExam(db, { userId: "student-a", moduleId: "mod", examAt: new Date("2027-02-03T08:00:00Z"), uploadId: "timetable-a" });
  const second = await proposeExam(db, { userId: "student-a", moduleId: "mod", examAt: new Date("2027-02-05T08:00:00Z"), uploadId: "timetable-a" });
  if (first === null || second === null) throw new Error("Expected timetable proposals");
  expect(await listExamProposals(db, "student-b")).toHaveLength(0);
  expect(await listExamProposals(db, "student-a")).toHaveLength(2);
  expect(await upsertExam(db, { userId: "student-a", moduleId: "mod", examAt: new Date("2027-02-01T08:00:00Z"), source: "manual" })).toBe(true);
  expect(await confirmExamProposal(db, "student-b", first)).toBe(false);
  expect((await listExams(db, "student-a"))[0]?.exam.examAt.toISOString()).toBe("2027-02-01T08:00:00.000Z");
  expect(await confirmExamProposal(db, "student-a", first)).toBe(true);
  expect(await confirmExamProposal(db, "student-a", first)).toBe(false);
  expect(await listExamProposals(db, "student-a")).toHaveLength(1);
  expect((await listExams(db, "student-a"))[0]?.exam.examAt.toISOString()).toBe("2027-02-03T08:00:00.000Z");
  expect(await confirmExamProposal(db, "student-a", second, { examAt: new Date("2027-02-07T08:00:00Z") })).toBe(true);
  expect((await listExams(db, "student-a")).length).toBe(1);
  expect((await listExams(db, "student-a"))[0]?.exam.examAt.toISOString()).toBe("2027-02-07T08:00:00.000Z");
  expect((await listExams(db, "student-b")).length).toBe(0);
});

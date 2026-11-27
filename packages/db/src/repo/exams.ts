import { and, asc, eq } from "drizzle-orm";
import type { Db } from "../client";
import { materialUpload, module, moduleEnrolment } from "../schema";
import { examProposal, moduleExam } from "../schema/exams";
import { newId } from "./ids";

export async function listExams(db: Db, userId: string) {
  return db.select({ exam: moduleExam, module }).from(moduleExam).innerJoin(module, eq(module.id, moduleExam.moduleId)).where(eq(moduleExam.userId, userId)).orderBy(asc(moduleExam.examAt));
}
export async function listExamProposals(db: Db, userId: string) {
  return db.select({ proposal: examProposal, module }).from(examProposal).innerJoin(module, eq(module.id, examProposal.moduleId)).where(eq(examProposal.userId, userId)).orderBy(asc(examProposal.examAt));
}
export async function proposeExam(db: Db, input: { userId: string; moduleId: string; examAt: Date; format?: string | null; venue?: string | null; uploadId: string }) {
  const [enrolment] = await db.select({ id: moduleEnrolment.id }).from(moduleEnrolment).where(and(eq(moduleEnrolment.userId, input.userId), eq(moduleEnrolment.moduleId, input.moduleId)));
  const [upload] = await db.select({ userId: materialUpload.userId, kind: materialUpload.kind }).from(materialUpload).where(eq(materialUpload.id, input.uploadId));
  if (!enrolment || upload?.userId !== input.userId || upload.kind !== "timetable") return null;
  const id = newId();
  const inserted = await db.insert(examProposal).values({ id, ...input }).onConflictDoNothing().returning({ id: examProposal.id });
  if (inserted.length === 0) return (await db.select({ id: examProposal.id }).from(examProposal).where(and(eq(examProposal.userId, input.userId), eq(examProposal.moduleId, input.moduleId), eq(examProposal.uploadId, input.uploadId), eq(examProposal.examAt, input.examAt))))[0]?.id ?? null;
  return id;
}
export async function confirmExamProposal(db: Db, userId: string, proposalId: string, update?: { examAt?: Date; format?: string | null }) {
  return db.transaction(async (tx) => {
    const [proposal] = await tx.select().from(examProposal).where(and(eq(examProposal.id, proposalId), eq(examProposal.userId, userId))).for("update");
    if (!proposal) return false;
    const saved = await saveExam(tx, {
      userId, moduleId: proposal.moduleId, examAt: update?.examAt ?? proposal.examAt,
      format: update?.format === undefined ? proposal.format : update.format, source: "timetable", uploadId: proposal.uploadId,
    });
    if (!saved) return false;
    await tx.delete(examProposal).where(and(eq(examProposal.id, proposalId), eq(examProposal.userId, userId)));
    return true;
  });
}
interface ExamInput {
  userId: string;
  moduleId: string;
  examAt: Date;
  format?: string | null;
  source: "timetable" | "manual";
  uploadId?: string | null;
}

export async function upsertExam(db: Db, input: ExamInput) {
  return db.transaction((tx) => saveExam(tx, input));
}

async function saveExam(tx: Db, input: ExamInput) {
  const [enrolled] = await tx.select({ id: moduleEnrolment.id })
    .from(moduleEnrolment)
    .where(and(eq(moduleEnrolment.userId, input.userId), eq(moduleEnrolment.moduleId, input.moduleId)))
    .for("key share");
  if (!enrolled) return false;
  const now = new Date();
  await tx.insert(moduleExam).values({ id: newId(), ...input, confirmedAt: now }).onConflictDoUpdate({
    target: [moduleExam.userId, moduleExam.moduleId],
    set: { examAt: input.examAt, format: input.format ?? null, source: input.source, uploadId: input.uploadId ?? null, confirmedAt: now, updatedAt: now },
  });
  return true;
}

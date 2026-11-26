import { expect, test } from "bun:test";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { recursionCurriculum } from "@tutorio/content";
import { sql } from "drizzle-orm";
import { getActiveTeacherRole, getKeyReviewItem, listKeyEvidence, seedCurriculum, submitQuestionReport, user } from "./index";
import { createTestDb, migrateTestDb } from "./testing";

test("E-008 migration preserves existing reports and evidence and grants no existing account teacher access", async () => {
  const source = join(import.meta.dirname, "../drizzle");
  const journal = JSON.parse(await readFile(join(source, "meta/_journal.json"), "utf8")) as { entries: { idx: number; tag: string }[] };
  const migration = journal.entries.find((entry) => entry.tag.endsWith("_e008_teacher_roles"));
  if (migration === undefined) throw new Error("E-008 migration missing from the journal");
  const folder = await mkdtemp(join(tmpdir(), "tutorio-migrations-e008-"));
  const writeJournal = (through: number) => writeFile(join(folder, "meta/_journal.json"),
    JSON.stringify({ ...journal, entries: journal.entries.filter((entry) => entry.idx <= through) }));
  try {
    await mkdir(join(folder, "meta"));
    for (const entry of journal.entries.filter((entry) => entry.idx <= migration.idx)) {
      await copyFile(join(source, `${entry.tag}.sql`), join(folder, `${entry.tag}.sql`));
    }
    await writeJournal(migration.idx - 1);
    const db = await createTestDb(folder);
    await seedCurriculum(db, recursionCurriculum);
    const question = recursionCurriculum.questions[0];
    if (question === undefined) throw new Error("Expected a seeded legacy question");
    await db.insert(user).values({ id: "reader", name: "Reader", email: "reader@example.com" });
    const date = new Date("2026-11-26T10:00:00Z");
    // Use the historical layout before applying the new column.
    await db.execute(sql`insert into question_key_evidence (id, question_id, key_version, source, verdict, answer, created_at)
      values ('old-solve', ${question.id}, 0, 'solve', 'proposes', '7', ${date.toISOString()})`);
    await db.execute(sql`insert into question_report (id, user_id, question_id, reason, note, created_at)
      values ('old-report', 'reader', ${question.id}, 'wrong_answer', 'Check the sign.', ${date.toISOString()})`);
    await db.execute(sql`update question set key_status = 'disputed', key_rule = 'report.open' where id = ${question.id}`);

    await writeJournal(migration.idx);
    await migrateTestDb(db, folder);
    expect(await getActiveTeacherRole(db, "reader")).toBeNull();
    const [evidence] = await listKeyEvidence(db, question.id);
    expect(evidence).toMatchObject({ id: "old-solve", answer: "7" });
    expect(evidence).not.toHaveProperty("legacyBaseline");
    expect(await getKeyReviewItem(db, question.id)).toMatchObject({
      status: "disputed", reports: [{ reason: "wrong_answer", note: "Check the sign." }],
    });
    expect(await submitQuestionReport(db, "reader", {
      questionId: question.id, sessionId: null, reason: "wrong_answer", note: null,
    }, { perDay: 2, since: new Date(0) }, date)).toBe("duplicate");
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}, 60000);

import { expect, test } from "bun:test";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq, sql } from "drizzle-orm";
import { getActiveTeacherRole, getKeyReviewItem, listKeyEvidence, question, submitQuestionReport, user } from "./index";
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
    const questionId = "legacy";
    const essay = "old-essay";
    const weighting = { points: [{ id: "p1", description: "State the rule", marks: 7 }], partial_min: 1 };
    await db.execute(sql`insert into curriculum (id, slug, title, version, status) values ('cur', 'cur', 'Course', '1', 'authored')`);
    await db.execute(sql`insert into question (id, curriculum_id, concept_ids, variant_group, difficulty, answer_type, prompt, expected_answer,
      is_transfer, position, source, key_status, key_version, key_rule)
      values (${questionId}, 'cur', '[]'::jsonb, 'v', 1, 'exact_value', 'Question', '4', false, 0, 'authored', null, 0, null),
      (${essay}, 'cur', '[]'::jsonb, 'v2', 1, 'free_text', 'Essay', null, false, 1, 'past_paper', 'verified', 7, 'open.mark_scheme')`);
    await db.execute(sql`insert into question_key_evidence (id, question_id, key_version, source, verdict, marking)
      values ('old-marking', ${essay}, 0, 'mark_scheme', 'proposes', ${JSON.stringify(weighting)}::jsonb)`);
    await db.insert(user).values({ id: "reader", name: "Reader", email: "reader@example.com" });
    const date = new Date("2026-11-26T10:00:00Z");
    // Use the historical layout before applying the new column.
    await db.execute(sql`insert into question_key_evidence (id, question_id, key_version, source, verdict, answer, created_at)
      values ('old-solve', ${questionId}, 0, 'solve', 'proposes', '7', ${date.toISOString()})`);
    await db.execute(sql`insert into question_report (id, user_id, question_id, reason, note, created_at)
      values ('old-report', 'reader', ${questionId}, 'wrong_answer', 'Check the sign.', ${date.toISOString()})`);
    await db.execute(sql`update question set key_status = 'disputed', key_rule = 'report.open' where id = ${questionId}`);

    await writeJournal(migration.idx);
    await migrateTestDb(db, folder);
    expect(await getActiveTeacherRole(db, "reader")).toBeNull();
    expect(await db.select({ marking: question.keyMarking, version: question.keyVersion }).from(question).where(eq(question.id, essay)))
      .toEqual([{ marking: weighting, version: 7 }]);
    const [evidence] = await listKeyEvidence(db, questionId);
    expect(evidence).toMatchObject({ id: "old-solve", answer: "7" });
    expect(evidence).not.toHaveProperty("legacyBaseline");
    // The review queries read columns that later migrations add, so bring the database up to date first.
    for (const entry of journal.entries.filter((entry) => entry.idx > migration.idx)) {
      await copyFile(join(source, `${entry.tag}.sql`), join(folder, `${entry.tag}.sql`));
    }
    await writeJournal(Infinity);
    await migrateTestDb(db, folder);
    expect(await getKeyReviewItem(db, questionId)).toMatchObject({
      status: "disputed", reports: [{ reason: "wrong_answer", note: "Check the sign." }],
    });
    expect(await submitQuestionReport(db, "reader", {
      questionId, sessionId: null, reason: "wrong_answer", note: null,
    }, { perDay: 2, since: new Date(0) }, date)).toBe("duplicate");
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}, 60000);

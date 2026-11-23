import { expect, test } from "bun:test";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { attempt, question } from "./index";
import { createTestDb, migrateTestDb } from "./testing";

test("E-006 migration: existing attempts become session attempts and existing questions stay outside D-10", async () => {
  const source = join(import.meta.dirname, "../drizzle");
  const folder = await mkdtemp(join(tmpdir(), "tutorio-migrations-e006-"));
  const journal = JSON.parse(await readFile(join(source, "meta/_journal.json"), "utf8")) as { entries: { idx: number; tag: string }[] };
  const mine = journal.entries.find((e) => e.tag.endsWith("_e006_key_status"));
  if (mine === undefined) throw new Error("E-006 migration missing from the journal");
  const through = async (idx: number) => {
    await writeFile(join(folder, "meta/_journal.json"), JSON.stringify({ ...journal, entries: journal.entries.filter((e) => e.idx <= idx) }));
  };
  try {
    await mkdir(join(folder, "meta"));
    for (const entry of journal.entries) await copyFile(join(source, `${entry.tag}.sql`), join(folder, `${entry.tag}.sql`));
    await through(mine.idx - 1);
    const db = await createTestDb(folder);
    await db.execute(sql`insert into "user" (id, name, email) values ('alice', 'Alice', 'alice@example.com')`);
    await db.execute(sql`insert into curriculum (id, slug, title, version, status) values ('cur', 'cur', 'Cur', '1', 'authored')`);
    await db.execute(sql`insert into concept (id, curriculum_id, name, description, difficulty, position) values ('k', 'cur', 'K', 'd', 1, 0)`);
    await db.execute(
      sql`insert into question (id, curriculum_id, concept_ids, variant_group, difficulty, answer_type, prompt, expected_answer, is_transfer, position) values ('q', 'cur', '["k"]'::jsonb, 'g', 1, 'exact_value', 'p', '4', false, 0)`,
    );
    await db.execute(sql`insert into course (id, user_id, curriculum_id) values ('c', 'alice', 'cur')`);
    await db.execute(sql`insert into learning_session (id, user_id, course_id, target_concept_id, state, session_data) values ('s', 'alice', 'c', 'k', 'PRACTICE', '{}'::jsonb)`);
    await db.execute(sql`insert into attempt (id, session_id, question_id, user_id, concept_id, response, outcome, graded_by) values ('a', 's', 'q', 'alice', 'k', '4', 'correct', 'deterministic')`);

    await through(mine.idx);
    await migrateTestDb(db, folder);

    expect(await db.select({ id: attempt.id, sessionId: attempt.sessionId, mode: attempt.mode, regradedOutcome: attempt.regradedOutcome, voidedAt: attempt.voidedAt }).from(attempt)).toEqual([
      { id: "a", sessionId: "s", mode: "session", regradedOutcome: null, voidedAt: null },
    ]);
    expect(await db.select({ status: question.keyStatus, version: question.keyVersion, rule: question.keyRule, expected: question.expectedAnswer }).from(question)).toEqual([
      { status: null, version: 0, rule: null, expected: "4" },
    ]);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}, 60000);

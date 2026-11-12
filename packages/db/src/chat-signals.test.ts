import { describe, expect, test } from "bun:test";
import { recursionCurriculum } from "@tutorio/content";
import { listStudentMisconceptions, recordChatMisconceptionSignal, resolveConceptMisconceptions, seedCurriculum, upsertStudentMisconception, user, type Db } from "./index";
import { createTestDb } from "./testing";

const T0 = new Date("2026-03-01T12:00:00Z");
const MIS = "mis-stops-itself";
const conceptOf = (id: string): string => recursionCurriculum.misconceptions.find((m) => m.id === id)?.concept_id ?? "";

async function setup(): Promise<Db> {
  const db = await createTestDb();
  await seedCurriculum(db, recursionCurriculum);
  await db.insert(user).values({ id: "alice", name: "alice", email: "alice@example.com" });
  return db;
}

const mine = async (db: Db) => (await listStudentMisconceptions(db, "alice")).find((m) => m.misconceptionTypeId === MIS);

describe("tutor chat misconception signals (R-011)", () => {
  test("a first sighting opens the mistake with no graded evidence; later ones only add to the chat count", async () => {
    const db = await setup();
    await recordChatMisconceptionSignal(db, "alice", MIS, T0);
    expect(await mine(db)).toMatchObject({ status: "active", evidenceCount: 0, chatSignalCount: 1 });
    await recordChatMisconceptionSignal(db, "alice", MIS, T0);
    expect(await mine(db)).toMatchObject({ evidenceCount: 0, chatSignalCount: 2 });
  });

  test("graded evidence and chat signals count separately", async () => {
    const db = await setup();
    await upsertStudentMisconception(db, "alice", MIS, T0);
    await recordChatMisconceptionSignal(db, "alice", MIS, T0);
    expect(await mine(db)).toMatchObject({ evidenceCount: 1, chatSignalCount: 1 });
  });

  test("a chat remark never reopens a mistake that graded answers resolved", async () => {
    const db = await setup();
    await upsertStudentMisconception(db, "alice", MIS, T0);
    await resolveConceptMisconceptions(db, "alice", conceptOf(MIS), T0);
    await recordChatMisconceptionSignal(db, "alice", MIS, T0);
    expect(await mine(db)).toMatchObject({ status: "resolved", chatSignalCount: 1 });
  });
});

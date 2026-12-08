import { describe, expect, test } from "bun:test";
import { unilagCs100FirstSemester } from "@tutorio/content";
import {
  classDropTopic,
  createClassDrop,
  createMaterialUpload,
  enqueueJob,
  enrolInModule,
  getDropAnalysis,
  insertMaterialChunkConcepts,
  job,
  insertMaterialChunks,
  listJobEvents,
  listModuleConcepts,
  listModules,
  masteryRecord,
  materialUpload,
  seedModules,
  setClassDropStatus,
  user,
  type Db,
} from "@tutorio/db";
import { createTestDb } from "@tutorio/db/testing";
import { eq } from "drizzle-orm";
import { createJobRunner } from "../jobs";
import { createMaterialsService } from "../materials/service";
import { createMemoryObjectStore } from "../materials/storage";
import { createLearningService } from "../service";
import { createModuleJobHandlers } from "../modules/jobs";
import { createModuleService } from "../modules/service";
import type { ModulePlannerOutput } from "../modules/agents";
import { agentOutput, createFakeGateway } from "../test-support";
import { createDropJobHandlers, JOB_DROP_ANALYSE } from "./jobs";

const NOW = new Date("2026-03-01T12:00:00Z");

async function harness() {
  const db: Db = await createTestDb();
  await seedModules(db, unilagCs100FirstSemester);
  for (const id of ["alice", "bob"]) await db.insert(user).values({ id, name: id, email: `${id}@example.com` });
  const now = (): Date => NOW;
  const fake = createFakeGateway();
  const learning = createLearningService({ db, gateway: fake.gateway, now });
  const materials = createMaterialsService({ db, gateway: fake.gateway, store: createMemoryObjectStore(), now });
  const jobs = { enqueue: (input: Parameters<typeof enqueueJob>[1]) => enqueueJob(db, input, now()) };
  const base = { db, gateway: fake.gateway, learning, jobs, now, generation: {} };
  const svc = createModuleService(base);
  const handlers = { ...createModuleJobHandlers({ ...base, materials }), ...createDropJobHandlers({ db, gateway: fake.gateway, now }) };
  const runner = createJobRunner({ db, now, handlers });
  const tick = () => runner.tick({ limit: 20, budgetMs: 60_000 });
  const mth = (await listModules(db, { institution: "UNILAG", level: 100, semester: "first" })).find((m) => m.code === "MTH101")?.id ?? "";
  for (const u of ["alice", "bob"]) await enrolInModule(db, u, mth);
  const plan: ModulePlannerOutput["result"] = {
    refusal: "",
    concepts: Array.from({ length: 9 }, (_, i) => ({
      key: `topic-${String(i + 1)}`,
      name: `Topic ${String(i + 1)}`,
      description: `What topic ${String(i + 1)} is about.`,
      outline_topic: i + 1,
      prerequisite_keys: i === 0 ? [] : [`topic-${String(i)}`],
      difficulty: 2,
      misconceptions: [{ key: "mix-up", description: "A common mix-up." }],
    })),
  };
  const buildMap = async (): Promise<string[]> => {
    fake.script("module.planner", { out: agentOutput(plan) });
    await svc.requestModuleMap("alice", mth);
    await tick();
    return (await listModuleConcepts(db, mth)).map((c) => c.conceptId);
  };
  let n = 0;
  /** A ready drop of `texts`; `links[i]` is the concept passage i is linked to, if any. Returns the passage ids. */
  const makeDrop = async (userId: string, dropId: string, texts: string[], links: (string | undefined)[] = []): Promise<string[]> => {
    await createClassDrop(db, userId, { id: dropId, moduleId: mth, title: "Week 3", takenOn: "2026-02-26" }, NOW);
    n += 1;
    const upload = await createMaterialUpload(db, userId, { id: `u${String(n)}`, kind: "notes", fileName: "n.txt", mimeType: "text/plain", sizeBytes: 1, storageKey: `k${String(n)}`, moduleId: mth, dropId, dropPosition: 0 }, NOW);
    await db.update(materialUpload).set({ status: "ready" }).where(eq(materialUpload.id, upload?.id ?? ""));
    const ids = texts.map((_, i) => `${dropId}-c${String(i)}`);
    await insertMaterialChunks(db, userId, upload?.id ?? "", { moduleId: mth }, texts.map((text, i) => ({ id: ids[i] ?? "", position: i, text, origin: "transcribed" as const })));
    const wanted = ids.flatMap((chunkId, i) => { const conceptId = links[i]; return conceptId === undefined ? [] : [{ chunkId, conceptId }]; });
    await insertMaterialChunkConcepts(db, userId, wanted);
    await setClassDropStatus(db, userId, dropId, "ready", NOW);
    return ids;
  };
  const analyse = async (userId: string, dropId: string) => {
    await enqueueJob(db, { kind: JOB_DROP_ANALYSE, dedupeKey: `${dropId}:${String(++n)}`, payload: { dropId }, userId }, NOW);
    return tick();
  };
  return { db, fake, tick, mth, buildMap, makeDrop, analyse };
}

describe("drop.analyse job (CD-004)", () => {
  test("stores covered and assumed concepts and the topics the model proposed, and only those it may", async () => {
    const h = await harness();
    const [, t2] = await h.buildMap();
    expect(t2).toBeDefined();
    const ids = await h.makeDrop("alice", "d1", ["Covered passage.", "Extra one about graphs.", "Extra two about graphs.", "Hello class!"], [t2, undefined, undefined, undefined]);
    h.fake.script("drop.cluster", {
      out: agentOutput({
        topics: [
          { name: "  Graphs ", description: "Nodes and edges.", passages: ["p1", "p2", "p99"] },
          { name: "Ghost", description: "Cites nothing real.", passages: ["p77"] },
        ],
      }),
    });
    expect(await h.analyse("alice", "d1")).toMatchObject({ ran: 1, failed: 0 });
    const a = await getDropAnalysis(h.db, "alice", "d1");
    expect(a?.analysedAt).not.toBeNull();
    expect(a?.concepts.map((c) => [c.conceptId, c.role, c.chunkCount])).toEqual([
      [(await listModuleConcepts(h.db, h.mth))[0]?.conceptId ?? "", "assumed", 0],
      [t2 ?? "", "covered", 1],
    ]);
    expect(a?.topics).toMatchObject([{ name: "Graphs", status: "proposed", chunkCount: 2 }]);
    expect(ids).toHaveLength(4);
    // Only unmatched passages were sent, under labels, never by database id.
    const sent = h.fake.callsFor("drop.cluster");
    expect(sent).toHaveLength(1);
    expect(sent[0]?.user).not.toContain("Covered passage");
    expect(sent[0]?.user).not.toContain("d1-c");
  });

  test("a mastered prerequisite is not assumed", async () => {
    const h = await harness();
    const [t1, t2] = await h.buildMap();
    await h.db.insert(masteryRecord).values({ id: "m1", userId: "alice", conceptId: t1 ?? "", state: "DEVELOPING" });
    await h.makeDrop("alice", "d1", ["Covered passage."], [t2]);
    await h.analyse("alice", "d1");
    expect((await getDropAnalysis(h.db, "alice", "d1"))?.concepts.map((c) => c.role)).toEqual(["covered"]);
    expect(h.fake.callsFor("drop.cluster")).toHaveLength(0);
  });

  test("a failed cluster call leaves no topics and the job still succeeds", async () => {
    const h = await harness();
    await h.buildMap();
    await h.makeDrop("alice", "d1", ["Unmatched notes."]);
    h.fake.script("drop.cluster", "fail");
    expect(await h.analyse("alice", "d1")).toMatchObject({ ran: 1, failed: 0 });
    const a = await getDropAnalysis(h.db, "alice", "d1");
    expect(a?.topics).toEqual([]);
    expect(a?.analysedAt).not.toBeNull();
  });

  test("re-analysis keeps accepted and dismissed topics and replaces proposed ones", async () => {
    const h = await harness();
    await h.buildMap();
    await h.makeDrop("alice", "d1", ["Notes on graphs.", "Notes on sorting.", "Notes on heaps."]);
    const topic = (name: string, p: string) => ({ name, description: `${name}.`, passages: [p] });
    h.fake.script("drop.cluster", { out: agentOutput({ topics: [topic("Graphs", "p1"), topic("Sorting", "p2"), topic("Heaps", "p3")] }) });
    await h.analyse("alice", "d1");
    const first = await getDropAnalysis(h.db, "alice", "d1");
    const idOf = (name: string): string => first?.topics.find((t) => t.name === name)?.id ?? "";
    await h.db.update(classDropTopic).set({ status: "accepted" }).where(eq(classDropTopic.id, idOf("Graphs")));
    await h.db.update(classDropTopic).set({ status: "dismissed" }).where(eq(classDropTopic.id, idOf("Sorting")));
    h.fake.script("drop.cluster", { out: agentOutput({ topics: [topic("Graphs", "p1"), topic("Sorting", "p2"), topic("Heaps", "p3"), topic("Trees", "p3")] }) });
    await h.analyse("alice", "d1");
    const after = await getDropAnalysis(h.db, "alice", "d1");
    expect(after?.topics.map((t) => [t.name, t.status]).sort()).toEqual([["Graphs", "accepted"], ["Heaps", "proposed"], ["Sorting", "dismissed"]]);
    expect(idOf("Heaps")).not.toBe(after?.topics.find((t) => t.name === "Heaps")?.id);
  });

  test("job events carry counts, never passage text", async () => {
    const h = await harness();
    await h.buildMap();
    await h.makeDrop("alice", "d1", ["SECRET-LECTURE-WORDS about graphs."]);
    h.fake.script("drop.cluster", { out: agentOutput({ topics: [{ name: "Graphs", description: "About SECRET-LECTURE-WORDS.", passages: ["p1"] }] }) });
    await h.analyse("alice", "d1");
    const jobs = await h.db.select().from(job).where(eq(job.kind, JOB_DROP_ANALYSE));
    expect(jobs).toHaveLength(1);
    for (const j of jobs) {
      const text = JSON.stringify([await listJobEvents(h.db, "alice", j.id), j.result]);
      expect(text).not.toContain("SECRET-LECTURE-WORDS");
    }
  });

  test("a module without a map is skipped, and a drop of another student is not found", async () => {
    const h = await harness();
    await h.makeDrop("alice", "d1", ["Notes."]);
    expect(await h.analyse("alice", "d1")).toMatchObject({ ran: 1, failed: 0 });
    expect((await getDropAnalysis(h.db, "alice", "d1"))?.analysedAt).toBeNull();
    expect(h.fake.callsFor("drop.cluster")).toHaveLength(0);
    await h.buildMap();
    const before = h.fake.callsFor("drop.cluster").length;
    expect(await h.analyse("bob", "d1")).toMatchObject({ failed: 1 });
    expect(h.fake.callsFor("drop.cluster")).toHaveLength(before);
  });

  test("when the map arrives, map_chunks queues analysis for the student's unanalysed ready drops only", async () => {
    const h = await harness();
    await h.makeDrop("alice", "d1", ["Notes."]);
    await h.makeDrop("alice", "d2", ["More notes."]);
    await h.makeDrop("bob", "d3", ["Bob's notes."]);
    h.fake.script("drop.cluster", { out: agentOutput({ topics: [] }) }, { out: agentOutput({ topics: [] }) }, { out: agentOutput({ topics: [] }) });
    await h.buildMap();
    // The tick that built the map ran map_chunks per student; the follow-up jobs run in the next tick.
    await h.tick();
    for (const [user, drop] of [["alice", "d1"], ["alice", "d2"], ["bob", "d3"]] as const) {
      expect((await getDropAnalysis(h.db, user, drop))?.analysedAt).not.toBeNull();
    }
  });
});

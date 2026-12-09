import { unilagCs100FirstSemester } from "@tutorio/content";
import {
  createClassDrop,
  createMaterialUpload,
  enqueueJob,
  enrolInModule,
  insertMaterialChunkConcepts,
  insertMaterialChunks,
  listModuleConcepts,
  listModules,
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
import { createDropNotesService } from "./notes-service";

export const NOW = new Date("2026-03-01T12:00:00Z");

export async function harness() {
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
  const makeDrop = async (userId: string, dropId: string, texts: string[], links: (string | undefined)[] = [], over: { origin?: "text" | "transcribed" | "ai_described"; mimeType?: string } = {}): Promise<string[]> => {
    await createClassDrop(db, userId, { id: dropId, moduleId: mth, title: "Week 3", takenOn: "2026-02-26" }, NOW);
    n += 1;
    const upload = await createMaterialUpload(db, userId, { id: `u${String(n)}`, kind: "notes", fileName: "n.txt", mimeType: over.mimeType ?? "text/plain", sizeBytes: 1, storageKey: `k${String(n)}`, moduleId: mth, dropId, dropPosition: 0 }, NOW);
    await db.update(materialUpload).set({ status: "ready" }).where(eq(materialUpload.id, upload?.id ?? ""));
    const ids = texts.map((_, i) => `${dropId}-c${String(i)}`);
    await insertMaterialChunks(db, userId, upload?.id ?? "", { moduleId: mth }, texts.map((text, i) => ({ id: ids[i] ?? "", position: i, text, origin: over.origin ?? ("transcribed" as const) })));
    const wanted = ids.flatMap((chunkId, i) => { const conceptId = links[i]; return conceptId === undefined ? [] : [{ chunkId, conceptId }]; });
    await insertMaterialChunkConcepts(db, userId, wanted);
    await setClassDropStatus(db, userId, dropId, "ready", NOW);
    return ids;
  };
  const analyse = async (userId: string, dropId: string) => {
    await enqueueJob(db, { kind: JOB_DROP_ANALYSE, dedupeKey: `${dropId}:${String(++n)}`, payload: { dropId }, userId }, NOW);
    return tick();
  };
  const notes = createDropNotesService({ db, gateway: fake.gateway, now, jobs });
  const requestNotes = async (userId: string, dropId: string) => {
    const r = await notes.request(userId, dropId);
    return r.ok ? tick() : r;
  };
  return { db, fake, tick, mth, plan, buildMap, makeDrop, analyse, notes, requestNotes };
}


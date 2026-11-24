import { describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import type { Curriculum } from "@tutorio/core";
import {
  addKeyEvidence,
  addKeyTokens,
  decideQuestionReports,
  finishMarkSchemeLink,
  getKeySpend,
  getMarkSchemeLink,
  keyJobState,
  listConceptNotePassages,
  listKeyCandidates,
  listMarkSchemeUploads,
  listKeyPaperItems,
  listReadyPendingLinks,
  makeKeysEligible,
  materialChunk,
  materialChunkConcept,
  materialUpload,
  module,
  pastPaper,
  pastQuestion,
  pastQuestionContribution,
  question,
  recordKeyRun,
  reserveKeyCall,
  seedCurriculum,
  submitQuestionReport,
  upsertMarkSchemeLink,
  user,
  utcDay,
  type Db,
} from "./index";
import { createTestDb } from "./testing";

const T0 = new Date("2026-05-01T10:00:00Z");
const later = (minutes: number): Date => new Date(T0.getTime() + minutes * 60_000);
const CONCEPT = "mod-k:c1";
const CUR: Curriculum = {
  id: "mod-k",
  slug: "mod-k",
  title: "K",
  version: "1",
  status: "generated",
  concepts: [
    { id: CONCEPT, curriculum_id: "mod-k", name: "C1", description: "d", prerequisite_concept_ids: [], difficulty: 2 },
    { id: "mod-k:c2", curriculum_id: "mod-k", name: "C2", description: "d", prerequisite_concept_ids: [], difficulty: 2 },
  ],
  questions: [],
  misconceptions: [],
};
const OPTS = { maxRuns: 3, windowMs: 24 * 3_600_000, limit: 50 };

async function setup(): Promise<Db> {
  const db = await createTestDb();
  await seedCurriculum(db, CUR);
  await db.insert(user).values(["alice", "bob"].map((id) => ({ id, name: id, email: `${id}@example.com` })));
  await db.insert(module).values({ id: "m1", institution: "UNILAG", programme: "CS", level: 100, semester: "first", code: "MTH101", title: "Maths", topics: [], domain: "math" });
  await db.insert(materialUpload).values([
    { id: "up-paper", userId: "alice", moduleId: "m1", kind: "past_paper", fileName: "2022.pdf", mimeType: "application/pdf", sizeBytes: 1, storageKey: "k1", status: "ready" },
    { id: "up-ms", userId: "alice", moduleId: "m1", kind: "mark_scheme", fileName: "2022 answers.pdf", mimeType: "application/pdf", sizeBytes: 1, storageKey: "k2", status: "ready" },
  ]);
  await db.insert(pastPaper).values({ id: "paper-1", uploadId: "up-paper", userId: "alice", moduleId: "m1", status: "confirmed", year: 2022 });
  return db;
}

let position = 1;
async function addItem(db: Db, id: string, opts: { status?: "unkeyed" | "proposed" | "verified" | "disputed"; confirmed?: boolean; needsDiagram?: boolean; scrubbed?: boolean; number?: string; owner?: string } = {}): Promise<void> {
  await db.insert(question).values({
    id,
    curriculumId: CUR.id,
    conceptIds: [CONCEPT],
    variantGroup: `pp-${id}`,
    difficulty: 3,
    answerType: "exact_value",
    prompt: `Item ${id}`,
    isTransfer: false,
    source: "past_paper",
    verificationTier: "unverified",
    keyStatus: opts.status ?? "unkeyed",
    position: position++,
  });
  await db.insert(pastQuestion).values({
    questionId: id,
    moduleId: "m1",
    sourceKind: "past_paper",
    itemType: "exact_value",
    keyClass: "closed",
    number: opts.number ?? "1",
    fingerprint: `fp-${id}`,
    simhash: "0",
    numberTokens: "",
    confirmedAt: opts.confirmed === false ? null : T0,
    scrubbedAt: opts.scrubbed === true ? T0 : null,
    needsDiagram: opts.needsDiagram ?? false,
  });
  await db.insert(pastQuestionContribution).values({ id: `c-${id}`, questionId: id, userId: opts.owner ?? "alice", paperId: "paper-1", uploadId: "up-paper", number: opts.number ?? "1" });
}

const ids = (rows: readonly { questionId: string }[]): string[] => rows.map((r) => r.questionId).sort();

describe("key spend (D-33)", () => {
  test("reservations stop at the call limit, per module and UTC day", async () => {
    const db = await setup();
    const limits = { calls: 3, tokens: 1_000 };
    const got = [];
    for (let i = 0; i < 5; i++) got.push(await reserveKeyCall(db, "m1", T0, limits));
    expect(got).toEqual([true, true, true, false, false]);
    expect(await getKeySpend(db, "m1", utcDay(T0))).toEqual({ calls: 3, tokens: 0 });
    // The next UTC day starts again from zero.
    const tomorrow = new Date("2026-05-02T00:00:01Z");
    expect(await reserveKeyCall(db, "m1", tomorrow, limits)).toBe(true);
    expect(await getKeySpend(db, "m1", utcDay(tomorrow))).toEqual({ calls: 1, tokens: 0 });
  });

  test("tokens count after each call, and a spent token budget refuses the next call", async () => {
    const db = await setup();
    const limits = { calls: 100, tokens: 1_000 };
    expect(await reserveKeyCall(db, "m1", T0, limits)).toBe(true);
    await addKeyTokens(db, "m1", T0, 600);
    expect(await reserveKeyCall(db, "m1", T0, limits)).toBe(true);
    await addKeyTokens(db, "m1", T0, 600);
    expect(await reserveKeyCall(db, "m1", T0, limits)).toBe(false);
    expect(await getKeySpend(db, "m1", utcDay(T0))).toEqual({ calls: 2, tokens: 1_200 });
  });

  test("concurrent reservations never overspend (atomic increment)", async () => {
    const db = await setup();
    const limits = { calls: 7, tokens: 1_000_000 };
    const results = await Promise.all(Array.from({ length: 25 }, () => reserveKeyCall(db, "m1", T0, limits)));
    expect(results.filter(Boolean)).toHaveLength(7);
    await Promise.all(Array.from({ length: 10 }, () => addKeyTokens(db, "m1", T0, 5)));
    expect(await getKeySpend(db, "m1", utcDay(T0))).toEqual({ calls: 7, tokens: 50 });
  });
});

describe("key candidates (acceptance 2)", () => {
  test("only confirmed, unkeyed or proposed items without a diagram, scrub or alias are candidates", async () => {
    const db = await setup();
    await addItem(db, "q-unkeyed");
    await addItem(db, "q-proposed", { status: "proposed" });
    await addItem(db, "q-verified", { status: "verified" });
    await addItem(db, "q-disputed", { status: "disputed" });
    await addItem(db, "q-draft", { confirmed: false });
    await addItem(db, "q-diagram", { needsDiagram: true });
    await addItem(db, "q-scrubbed", { scrubbed: true });
    await addItem(db, "q-alias");
    await db.update(pastQuestion).set({ aliasOf: "q-unkeyed" }).where(eq(pastQuestion.questionId, "q-alias"));
    const rows = await listKeyCandidates(db, { now: T0, ...OPTS });
    expect(ids(rows)).toEqual(["q-proposed", "q-unkeyed"]);
    expect(rows.every((r) => r.userId === "alice" && r.moduleId === "m1" && !r.freshWindow)).toBe(true);
  });

  test("an item with no active contributor is skipped", async () => {
    const db = await setup();
    await addItem(db, "q1");
    await db.update(pastQuestionContribution).set({ withdrawnAt: T0 }).where(eq(pastQuestionContribution.questionId, "q1"));
    expect(await listKeyCandidates(db, { now: T0, ...OPTS })).toEqual([]);
  });

  test("backoff, the 3-run window and the 24-hour wait", async () => {
    const db = await setup();
    await addItem(db, "q1");
    await recordKeyRun(db, "q1", { now: T0, outcome: "failed", countRun: true, nextEligibleAt: later(10) });
    expect(await listKeyCandidates(db, { now: later(5), ...OPTS })).toEqual([]);
    expect(ids(await listKeyCandidates(db, { now: later(10), ...OPTS }))).toEqual(["q1"]);
    await recordKeyRun(db, "q1", { now: later(10), outcome: "failed", countRun: true, nextEligibleAt: later(20) });
    await recordKeyRun(db, "q1", { now: later(20), outcome: "failed", countRun: true, nextEligibleAt: later(20 + 24 * 60) });
    const [state] = await db.select().from(keyJobState).where(eq(keyJobState.questionId, "q1"));
    expect(state?.runs).toBe(3);
    expect(await listKeyCandidates(db, { now: later(60), ...OPTS })).toEqual([]);
    const after = await listKeyCandidates(db, { now: later(20 + 24 * 60), ...OPTS });
    expect(after.map((r) => [r.questionId, r.freshWindow])).toEqual([["q1", true]]);
  });

  test("new mark-scheme evidence or a closed report makes a waiting item eligible at once, with a fresh window", async () => {
    const db = await setup();
    await addItem(db, "q1");
    await addItem(db, "q2");
    for (const q of ["q1", "q2"]) {
      for (let i = 0; i < 3; i++) await recordKeyRun(db, q, { now: T0, outcome: "failed", countRun: true, nextEligibleAt: later(24 * 60) });
    }
    expect(await listKeyCandidates(db, { now: later(1), ...OPTS })).toEqual([]);

    await addKeyEvidence(db, { questionId: "q1", source: "mark_scheme", verdict: "proposes", value: { kind: "answer", answer: "4" }, uploadId: "up-ms" }, later(2));
    // q1 is proposed now (a mark scheme alone); it is a candidate with a fresh window.
    let rows = await listKeyCandidates(db, { now: later(3), ...OPTS });
    expect(rows.map((r) => [r.questionId, r.freshWindow])).toEqual([["q1", true]]);

    await submitQuestionReport(db, "bob", { questionId: "q2", sessionId: null, reason: "wrong_answer", note: null }, { perDay: 10, since: new Date(0) }, later(4));
    rows = await listKeyCandidates(db, { now: later(5), ...OPTS });
    expect(ids(rows)).toEqual(["q1"]); // q2 is disputed by the open report
    await decideQuestionReports(db, "q2", "dismissed", "admin", later(6));
    rows = await listKeyCandidates(db, { now: later(7), ...OPTS });
    expect(rows.map((r) => [r.questionId, r.freshWindow]).sort()).toEqual([
      ["q1", true],
      ["q2", true],
    ]);
  });

  test("a module out of budget does not make the item eligible again before the next day", async () => {
    const db = await setup();
    await addItem(db, "q1");
    await recordKeyRun(db, "q1", { now: T0, outcome: "done", countRun: true, nextEligibleAt: later(10) });
    await addKeyEvidence(db, { questionId: "q1", source: "mark_scheme", verdict: "proposes", value: { kind: "answer", answer: "4" }, uploadId: "up-ms" }, later(1));
    await recordKeyRun(db, "q1", { now: later(2), outcome: "budget", countRun: false, nextEligibleAt: later(14 * 60) });
    expect(await listKeyCandidates(db, { now: later(30), ...OPTS })).toEqual([]);
    expect(ids(await listKeyCandidates(db, { now: later(14 * 60), ...OPTS }))).toEqual(["q1"]);
  });

  test("makeKeysEligible starts a fresh window now", async () => {
    const db = await setup();
    await addItem(db, "q1");
    for (let i = 0; i < 3; i++) await recordKeyRun(db, "q1", { now: T0, outcome: "failed", countRun: true, nextEligibleAt: later(24 * 60) });
    await makeKeysEligible(db, ["q1", "q1"], later(1));
    const [state] = await db.select().from(keyJobState).where(eq(keyJobState.questionId, "q1"));
    expect(state?.runs).toBe(0);
    expect(ids(await listKeyCandidates(db, { now: later(1), ...OPTS }))).toEqual(["q1"]);
  });
});

describe("mark-scheme links and paper items", () => {
  test("paper items are the student's confirmed items from that paper; links record counts and numbers only", async () => {
    const db = await setup();
    await addItem(db, "q1", { number: "1" });
    await addItem(db, "q2", { number: "2a" });
    await addItem(db, "q3", { number: "3", confirmed: false });
    await addItem(db, "q4", { number: "4", owner: "bob" });
    expect((await listKeyPaperItems(db, "alice", "paper-1")).map((i) => i.number)).toEqual(["1", "2a"]);
    expect(await listKeyPaperItems(db, "bob", "paper-1")).toHaveLength(1);

    await upsertMarkSchemeLink(db, { uploadId: "up-ms", paperId: "paper-1", userId: "alice" }, T0);
    expect(await listReadyPendingLinks(db, 10)).toEqual([{ uploadId: "up-ms", userId: "alice", paperId: "paper-1" }]);
    await finishMarkSchemeLink(db, "up-ms", { status: "matched", matched: 2, unmatched: ["5"] });
    expect(await getMarkSchemeLink(db, "up-ms")).toMatchObject({ status: "matched", matched: 2, unmatched: ["5"] });
    expect(await listReadyPendingLinks(db, 10)).toEqual([]);
    const uploads = await listMarkSchemeUploads(db, "alice", "m1");
    expect(uploads.map((u) => [u.uploadId, u.link?.paperId])).toEqual([["up-ms", "paper-1"]]);
    expect(await listMarkSchemeUploads(db, "bob", "m1")).toEqual([]);
    // Re-linking starts again from pending.
    await upsertMarkSchemeLink(db, { uploadId: "up-ms", paperId: "paper-1", userId: "alice" }, later(1));
    expect(await getMarkSchemeLink(db, "up-ms")).toMatchObject({ status: "pending", matched: 0, unmatched: [] });
    // Deleting the upload deletes the link.
    await db.delete(materialUpload).where(eq(materialUpload.id, "up-ms"));
    expect(await getMarkSchemeLink(db, "up-ms")).toBeNull();
  });

  test("an item merged into an earlier one is matched as the row it was merged into", async () => {
    const db = await setup();
    await addItem(db, "q-old", { number: "1" });
    await addItem(db, "q-new", { number: "2" });
    await db.update(pastQuestion).set({ aliasOf: "q-old" }).where(eq(pastQuestion.questionId, "q-new"));
    expect((await listKeyPaperItems(db, "alice", "paper-1")).map((i) => [i.number, i.questionId])).toEqual([
      ["1", "q-old"],
      ["2", "q-old"],
    ]);
  });

  test("a pending link waits while its paper is not confirmed", async () => {
    const db = await setup();
    await db.update(pastPaper).set({ status: "review" }).where(eq(pastPaper.id, "paper-1"));
    await upsertMarkSchemeLink(db, { uploadId: "up-ms", paperId: "paper-1", userId: "alice" }, T0);
    expect(await listReadyPendingLinks(db, 10)).toEqual([]);
  });
});

describe("notes passages for the key reviewer", () => {
  test("only the student's own ready notes mapped to the item's concepts, at most the limit", async () => {
    const db = await setup();
    await db.insert(materialUpload).values([
      { id: "n-alice", userId: "alice", moduleId: "m1", kind: "notes", fileName: "week1.pdf", mimeType: "application/pdf", sizeBytes: 1, storageKey: "n1", status: "ready" },
      { id: "n-bob", userId: "bob", moduleId: "m1", kind: "notes", fileName: "bob.pdf", mimeType: "application/pdf", sizeBytes: 1, storageKey: "n2", status: "ready" },
    ]);
    const chunks = [
      { id: "ch1", uploadId: "n-alice", userId: "alice", moduleId: "m1", position: 0, text: "alice c1 first" },
      { id: "ch2", uploadId: "n-alice", userId: "alice", moduleId: "m1", position: 1, text: "alice c2" },
      { id: "ch3", uploadId: "n-alice", userId: "alice", moduleId: "m1", position: 2, text: "alice c1 second" },
      { id: "ch4", uploadId: "n-bob", userId: "bob", moduleId: "m1", position: 0, text: "bob c1" },
    ];
    await db.insert(materialChunk).values(chunks);
    await db.insert(materialChunkConcept).values([
      { chunkId: "ch1", conceptId: CONCEPT, userId: "alice" },
      { chunkId: "ch2", conceptId: "mod-k:c2", userId: "alice" },
      { chunkId: "ch3", conceptId: CONCEPT, userId: "alice" },
      { chunkId: "ch4", conceptId: CONCEPT, userId: "bob" },
    ]);
    const got = await listConceptNotePassages(db, { userId: "alice", moduleId: "m1", conceptIds: [CONCEPT], limit: 3 });
    expect(got.map((g) => g.text)).toEqual(["alice c1 first", "alice c1 second"]);
    expect(await listConceptNotePassages(db, { userId: "alice", moduleId: "m1", conceptIds: [CONCEPT], limit: 1 })).toHaveLength(1);
    expect(await listConceptNotePassages(db, { userId: "alice", moduleId: "m1", conceptIds: [], limit: 3 })).toEqual([]);
  });
});

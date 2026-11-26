import { describe, expect, test } from "bun:test";
import { and, eq, sql } from "drizzle-orm";
import type { Curriculum } from "@tutorio/core";
import {
  addKeyEvidence,
  canSeeQuestion,
  confirmPaper,
  createPastPaper,
  deletePaperItem,
  editPaperItem,
  getPaperForUser,
  listKeyEvidence,
  listPaperItems,
  listPapersReadyToExtract,
  listVisibleExtraQuestions,
  listVisibleBlueprintItems,
  materialUpload,
  mergePaperItems,
  module,
  moduleEnrolment,
  pastQuestion,
  pastQuestionContribution,
  question,
  questionKeyEvidence,
  questionStem,
  releaseUploadItems,
  retiredQuestion,
  splitPaperItem,
  storeModuleMap,
  storePaperExtraction,
  user,
  withdrawKeyEvidence,
  type Db,
  type NewPaperItem,
} from "./index";
import { createTestDb } from "./testing";

const T0 = new Date("2026-05-01T10:00:00Z");
const at = (minutes: number): Date => new Date(T0.getTime() + minutes * 60_000);

const CURRICULUM: Curriculum = {
  id: "mod-mth101",
  slug: "mod-unilag-mth101",
  title: "MTH101",
  version: "1",
  status: "generated",
  concepts: [
    { id: "mod-mth101--sets", curriculum_id: "mod-mth101", name: "Sets", description: "Sets and subsets", prerequisite_concept_ids: [], difficulty: 2 },
    { id: "mod-mth101--complex", curriculum_id: "mod-mth101", name: "Complex numbers", description: "i squared is -1", prerequisite_concept_ids: [], difficulty: 2 },
  ],
  questions: [],
  misconceptions: [],
};
const SETS = "mod-mth101--sets";
const COMPLEX = "mod-mth101--complex";
const LONG =
  "A particle moves along a straight line so that its displacement s metres from a fixed point O after t seconds is given by s = 2t^3 - 9t^2 + 12t. Find the velocity of the particle when t = 2 and the times at which it is instantly at rest.";

function item(number: string, prompt: string, over: Partial<NewPaperItem> = {}): NewPaperItem {
  return { number, stemKey: null, prompt, itemType: "exact_value", marks: 2, options: [], language: "python", diagramNote: null, needsDiagram: false, conceptIds: [COMPLEX], printedAnswer: null, ...over };
}

async function setup(): Promise<Db> {
  const db = await createTestDb();
  await db.insert(user).values(["alice", "bob"].map((id) => ({ id, name: id, email: `${id}@example.com` })));
  await db.insert(module).values({ id: "m-mth101", institution: "UNILAG", programme: "CS", level: 100, semester: "first", code: "MTH101", title: "Mathematics", topics: ["Sets"], domain: "math" });
  await db.insert(moduleEnrolment).values(["alice", "bob"].map((u) => ({ id: `en-${u}`, userId: u, moduleId: "m-mth101" })));
  await storeModuleMap(db, {
    moduleId: "m-mth101",
    curriculum: CURRICULUM,
    builtBy: "alice",
    builtFrom: { outline: true, syllabusFiles: 0, notesFiles: 0 },
    outlineTopics: new Map([[SETS, 1]]),
  });
  return db;
}

async function upload(db: Db, id: string, userId = "alice"): Promise<void> {
  await db.insert(materialUpload).values({ id, userId, moduleId: "m-mth101", kind: "past_paper", fileName: `${id}.pdf`, mimeType: "application/pdf", sizeBytes: 10, storageKey: `k-${id}`, status: "ready" });
}

/** A paper in review with the given items. */
async function paperWith(db: Db, uploadId: string, items: NewPaperItem[], stems: { key: string; text: string }[] = [], userId = "alice"): Promise<string> {
  await upload(db, uploadId, userId);
  const paper = await createPastPaper(db, { uploadId, userId, moduleId: "m-mth101", status: "extracting" }, T0);
  const stored = await storePaperExtraction(db, { paperId: paper.id, curriculumId: CURRICULUM.id, meta: { year: 2022, session: "2021/2022", semester: "first", label: "MTH101 2022" }, stems, items }, at(1));
  expect(stored).toBe(true);
  return paper.id;
}

const itemsOf = async (db: Db, paperId: string, userId = "alice") => listPaperItems(db, userId, { paperId });

describe("storing an extraction", () => {
  test("items start private, unkeyed and unconfirmed, and are visible to nobody until confirmed", async () => {
    const db = await setup();
    const paperId = await paperWith(db, "up1", [item("1a", "Find i^2.", { printedAnswer: "-1" }), item("1b", LONG)]);
    const rows = await itemsOf(db, paperId);
    expect(rows.map((r) => [r.number, r.keyStatus, r.confirmed, r.needsTag])).toEqual([
      ["1a", "unkeyed", false, false],
      ["1b", "unkeyed", false, false],
    ]);
    expect(rows[0]?.printedAnswer).toBe("-1");
    expect(rows[0]?.parentNumber).toBe("1");
    expect(await listVisibleExtraQuestions(db, "alice", CURRICULUM.id)).toEqual([]);
    expect(await canSeeQuestion(db, "alice", rows[0]?.questionId ?? "")).toBe(false);
    expect((await getPaperForUser(db, "alice", paperId))?.status).toBe("review");
    expect((await getPaperForUser(db, "alice", paperId))?.itemCount).toBe(2);
  });

  test("a job that runs twice stores once", async () => {
    const db = await setup();
    const paperId = await paperWith(db, "up1", [item("1", "Find i^2.")]);
    const again = await storePaperExtraction(db, { paperId, curriculumId: CURRICULUM.id, meta: { year: null, session: null, semester: null, label: null }, stems: [], items: [item("1", "x")] }, at(2));
    expect(again).toBe(false);
    expect(await itemsOf(db, paperId)).toHaveLength(1);
  });

  test("a stem is stored once and shown with its parts", async () => {
    const db = await setup();
    const paperId = await paperWith(db, "up1", [item("1a", "Find a.", { stemKey: "s1" }), item("1b", "Find b.", { stemKey: "s1" })], [{ key: "s1", text: "Let z = 1 + i." }]);
    expect(await db.select().from(questionStem)).toHaveLength(1);
    expect((await itemsOf(db, paperId)).map((r) => r.stem)).toEqual(["Let z = 1 + i.", "Let z = 1 + i."]);
  });

  test("an item with no concept needs a tag", async () => {
    const db = await setup();
    const paperId = await paperWith(db, "up1", [item("1", "Find i^2.", { conceptIds: [] })]);
    expect((await itemsOf(db, paperId))[0]?.needsTag).toBe(true);
  });

  test("papers waiting for a map are found once the module has one", async () => {
    const db = await setup();
    await upload(db, "up1");
    await createPastPaper(db, { uploadId: "up1", userId: "alice", moduleId: "m-mth101", status: "awaiting_map" }, T0);
    expect((await listPapersReadyToExtract(db, 10)).map((p) => p.uploadId)).toEqual(["up1"]);
    await db.insert(module).values({ id: "m-other", institution: "UNILAG", programme: "CS", level: 100, semester: "first", code: "OTH101", title: "Other", topics: [], domain: "math" });
    await db.insert(moduleEnrolment).values({ id: "en-o", userId: "alice", moduleId: "m-other" });
    await db.insert(materialUpload).values({ id: "up-o", userId: "alice", moduleId: "m-other", kind: "past_paper", fileName: "o.pdf", mimeType: "application/pdf", sizeBytes: 1, storageKey: "k", status: "ready" });
    await createPastPaper(db, { uploadId: "up-o", userId: "alice", moduleId: "m-other", status: "awaiting_map" }, T0);
    expect((await listPapersReadyToExtract(db, 10)).map((p) => p.uploadId)).toEqual(["up1"]);
  });
});

describe("visible blueprint inputs", () => {
  test("counts only a learner's confirmed visible past papers, excluding assignments and retired questions", async () => {
    const db = await setup();
    const validPaper = await paperWith(db, "bp-valid", [item("1", "Find i squared for blueprint.", { marks: 4 })]);
    const aliasPaper = await paperWith(db, "bp-alias", [item("1", "Find i squared for blueprint.", { marks: 6 })]);
    const assignmentPaper = await paperWith(db, "bp-assignment", [item("1", "Find i cubed for blueprint.", { marks: 3 })]);
    const retiredPaper = await paperWith(db, "bp-retired", [item("1", "Find i to the fourth for blueprint.", { marks: 2 })]);
    expect((await confirmPaper(db, "alice", validPaper, at(5))).ok).toBe(true);
    expect(await confirmPaper(db, "alice", aliasPaper, at(6))).toMatchObject({ ok: true, merged: 1 });
    for (const paperId of [assignmentPaper, retiredPaper]) expect((await confirmPaper(db, "alice", paperId, at(7))).ok).toBe(true);
    const [valid] = await itemsOf(db, validPaper);
    const [aliasItem] = await itemsOf(db, aliasPaper);
    const [assignment] = await itemsOf(db, assignmentPaper);
    const [retired] = await itemsOf(db, retiredPaper);
    await db.update(pastQuestion).set({ sourceKind: "assignment" }).where(eq(pastQuestion.questionId, assignment?.questionId ?? ""));
    await db.insert(retiredQuestion).values({ questionId: retired?.questionId ?? "", retiredBy: "reviewer" });

    const own = await listVisibleBlueprintItems(db, "alice", "m-mth101");
    const appearances: [string, string][] = [
      [validPaper, valid?.questionId ?? ""],
      [aliasPaper, valid?.questionId ?? ""],
    ];
    expect(own.map((row) => [row.paperKey, row.questionId] as [string, string]).sort(([a], [b]) => a.localeCompare(b)))
      .toEqual(appearances.sort(([a], [b]) => a.localeCompare(b)));
    expect(await listVisibleBlueprintItems(db, "bob", "m-mth101")).toEqual([]);

    await db.update(pastQuestionContribution).set({ sharedAt: at(8) }).where(eq(pastQuestionContribution.questionId, valid?.questionId ?? ""));
    expect((await listVisibleBlueprintItems(db, "bob", "m-mth101")).map((row) => row.paperKey)).toEqual([validPaper]);
    expect(aliasItem?.practiceId).toBe(valid?.questionId);
  });
});

describe("editing, splitting, merging and deleting drafts", () => {
  test("an edit recomputes the print and the class, and keeps numbers unique within the paper", async () => {
    const db = await setup();
    const paperId = await paperWith(db, "up1", [item("1a", "Find i^2."), item("1b", "Find i^3.")]);
    const [a, b] = await itemsOf(db, paperId);
    const before = await db.select().from(pastQuestion).where(eq(pastQuestion.questionId, a?.questionId ?? ""));
    expect(await editPaperItem(db, "alice", a?.questionId ?? "", { prompt: "Find i^4.", marks: 3, itemType: "essay" }, at(2))).toEqual({ ok: true });
    const [after] = await db.select().from(pastQuestion).where(eq(pastQuestion.questionId, a?.questionId ?? ""));
    expect(after?.fingerprint).not.toBe(before[0]?.fingerprint);
    expect([after?.itemType, after?.keyClass, after?.marks]).toEqual(["essay", "open", 3]);
    const [q] = await db.select().from(question).where(eq(question.id, a?.questionId ?? ""));
    expect([q?.prompt, q?.answerType]).toEqual(["Find i^4.", "free_text"]);
    expect(await editPaperItem(db, "alice", a?.questionId ?? "", { number: "1b" }, at(3))).toEqual({ ok: false, error: "duplicate_number" });
    expect(await editPaperItem(db, "alice", a?.questionId ?? "", { conceptIds: ["nope"] }, at(3))).toEqual({ ok: false, error: "unknown_concept" });
    expect(await editPaperItem(db, "alice", a?.questionId ?? "", { prompt: "   " }, at(3))).toEqual({ ok: false, error: "invalid", detail: "empty_prompt" });
    expect(await editPaperItem(db, "alice", a?.questionId ?? "", { itemType: "mcq" }, at(3))).toEqual({ ok: false, error: "invalid", detail: "too_few_options" });
    expect(await editPaperItem(db, "alice", a?.questionId ?? "", { number: "2" }, at(3))).toEqual({ ok: true });
    expect(await editPaperItem(db, "bob", b?.questionId ?? "", { prompt: "hijack" }, at(3))).toEqual({ ok: false, error: "not_found" });
  });

  test("tagging clears needs_tag", async () => {
    const db = await setup();
    const paperId = await paperWith(db, "up1", [item("1", "Find i^2.", { conceptIds: [] })]);
    const [a] = await itemsOf(db, paperId);
    expect(await editPaperItem(db, "alice", a?.questionId ?? "", { conceptIds: [SETS] }, at(2))).toEqual({ ok: true });
    expect((await itemsOf(db, paperId))[0]).toMatchObject({ needsTag: false, conceptIds: [SETS] });
  });

  test("split cuts one item in two in paper order; merge joins them again", async () => {
    const db = await setup();
    const paperId = await paperWith(db, "up1", [item("1", "Part one. Part two."), item("2", "Next question.")]);
    const [one] = await itemsOf(db, paperId);
    expect(await splitPaperItem(db, "alice", one?.questionId ?? "", { numbers: ["1a", "1b"], prompts: ["Part one.", "Part two."] }, at(2))).toEqual({ ok: true });
    let rows = await itemsOf(db, paperId);
    expect(rows.map((r) => [r.number, r.prompt])).toEqual([["1a", "Part one."], ["1b", "Part two."], ["2", "Next question."]]);
    expect((await getPaperForUser(db, "alice", paperId))?.itemCount).toBe(3);
    expect(await splitPaperItem(db, "alice", one?.questionId ?? "", { numbers: ["1a", "2"], prompts: ["x", "y"] }, at(3))).toEqual({ ok: false, error: "duplicate_number" });

    expect(await mergePaperItems(db, "alice", [rows[1]?.questionId ?? "", rows[0]?.questionId ?? ""], at(4))).toEqual({ ok: true });
    rows = await itemsOf(db, paperId);
    expect(rows.map((r) => [r.number, r.prompt, r.marks])).toEqual([["1a", "Part one.\n\nPart two.", 2], ["2", "Next question.", 2]]);
    expect((await getPaperForUser(db, "alice", paperId))?.itemCount).toBe(2);
  });

  test("deleting a draft removes the row and its stem", async () => {
    const db = await setup();
    const paperId = await paperWith(db, "up1", [item("1", "Find a.", { stemKey: "s1" })], [{ key: "s1", text: "Let z = 1 + i." }]);
    const [a] = await itemsOf(db, paperId);
    expect(await deletePaperItem(db, "alice", a?.questionId ?? "", at(2))).toEqual({ ok: true });
    expect(await itemsOf(db, paperId)).toEqual([]);
    expect(await db.select().from(questionStem)).toEqual([]);
    expect(await db.select().from(question)).toEqual([]);
  });
});

describe("confirming", () => {
  test("untagged items block the confirmation", async () => {
    const db = await setup();
    const paperId = await paperWith(db, "up1", [item("1", "Find i^2."), item("2", "Find i^3.", { conceptIds: [] })]);
    expect(await confirmPaper(db, "alice", paperId, at(2))).toEqual({ ok: false, error: "needs_tag", count: 1 });
  });

  test("confirmed items are visible to their owner only, and a printed answer becomes mark scheme evidence", async () => {
    const db = await setup();
    const paperId = await paperWith(db, "up1", [item("1a", "Find i^2.", { printedAnswer: "-1" }), item("1b", LONG)]);
    expect(await confirmPaper(db, "alice", paperId, at(2))).toEqual({ ok: true, confirmed: 2, merged: 0 });
    const rows = await itemsOf(db, paperId);
    expect(rows.map((r) => [r.number, r.keyStatus, r.confirmed, r.printedAnswer])).toEqual([
      ["1a", "proposed", true, null],
      ["1b", "unkeyed", true, null],
    ]);
    const evidence = await listKeyEvidence(db, rows[0]?.questionId ?? "");
    expect(evidence.map((e) => [e.source, e.verdict, e.answer, e.uploadId])).toEqual([["mark_scheme", "proposes", "-1", "up1"]]);
    const [q] = await db.select().from(question).where(eq(question.id, rows[0]?.questionId ?? ""));
    expect([q?.keyStatus, q?.expectedAnswer, q?.keyVersion]).toEqual(["proposed", "-1", 1]);
    expect((await listVisibleExtraQuestions(db, "alice", CURRICULUM.id)).map((x) => x.id)).toEqual(rows.map((r) => r.questionId));
    expect(await listVisibleExtraQuestions(db, "bob", CURRICULUM.id)).toEqual([]);
    expect(await canSeeQuestion(db, "bob", rows[0]?.questionId ?? "")).toBe(false);
    expect((await getPaperForUser(db, "alice", paperId))?.status).toBe("confirmed");
    expect(await confirmPaper(db, "alice", paperId, at(3))).toEqual({ ok: false, error: "not_in_review" });
    expect(await confirmPaper(db, "bob", paperId, at(3))).toEqual({ ok: false, error: "not_found" });
  });

  test.skipIf(!process.env["TEST_DATABASE_URL"])("confirmation rechecks drafts after an upload release under the module lock", async () => {
    const db = await setup();
    const paperId = await paperWith(db, "up1", [item("1", "Find i^2."), item("2", "Find i^3.")]);
    let ready: () => void = () => undefined;
    let remove: () => void = () => undefined;
    const hasLock = new Promise<void>((resolve) => { ready = resolve; });
    const removeNow = new Promise<void>((resolve) => { remove = resolve; });
    const release = db.transaction(async (tx) => {
      await tx.select({ id: module.id }).from(module).where(eq(module.id, "m-mth101")).for("no key update");
      ready();
      await removeNow;
      return releaseUploadItems(tx, "alice", "up1", at(2));
    });
    await hasLock;
    const confirmation = confirmPaper(db, "alice", paperId, at(3));

    let waited = false;
    try {
      const waiting = sql<boolean>`exists (select 1 from pg_stat_activity
        where datname = current_database() and wait_event_type = 'Lock')`;
      for (let i = 0; i < 300 && !waited; i += 1) {
        const [state] = await db.select({ waiting }).from(module).where(eq(module.id, "m-mth101"));
        waited = state?.waiting ?? false;
        if (!waited) await Bun.sleep(10);
      }
    } finally {
      remove();
    }

    const [released, confirmed] = await Promise.all([release, confirmation]);
    expect(waited).toBe(true);
    expect(released).toEqual({ removed: 2, withdrawn: 0, scrubbed: 0 });
    expect(confirmed).toEqual({ ok: false, error: "empty" });
    expect(await itemsOf(db, paperId)).toEqual([]);
  }, 60_000);

  test("a printed answer for a multiple-choice item must name one of its options", async () => {
    const db = await setup();
    const options = [{ id: "a", text: "1" }, { id: "b", text: "-1" }];
    const paperId = await paperWith(db, "up1", [
      item("1", "What is i^2?", { itemType: "mcq", options, printedAnswer: "(B)" }),
      item("2", "What is i^4?", { itemType: "mcq", options, printedAnswer: "z" }),
    ]);
    await confirmPaper(db, "alice", paperId, at(2));
    const rows = await itemsOf(db, paperId);
    expect(rows.map((r) => r.keyStatus)).toEqual(["proposed", "unkeyed"]);
    const [q] = await db.select().from(question).where(eq(question.id, rows[0]?.questionId ?? ""));
    expect(q?.expectedAnswer).toBe("b");
  });

  test("an open item's printed answer becomes marking points", async () => {
    const db = await setup();
    const paperId = await paperWith(db, "up1", [item("1", "Define a set.", { itemType: "short_answer", printedAnswer: "1. a collection of objects\n2. the objects are distinct" })]);
    await confirmPaper(db, "alice", paperId, at(2));
    const [row] = await itemsOf(db, paperId);
    const [ev] = await listKeyEvidence(db, row?.questionId ?? "");
    expect(ev?.marking?.points.map((p) => p.description)).toEqual(["a collection of objects", "the objects are distinct"]);
    expect(row?.keyStatus).toBe("verified");
  });

  test("the same question in a later paper merges into the student's earlier item (D-21)", async () => {
    const db = await setup();
    const first = await paperWith(db, "up1", [item("1", LONG), item("2", "Find i^2.")]);
    await confirmPaper(db, "alice", first, at(2));
    const [orig] = await itemsOf(db, first);
    const second = await paperWith(db, "up2", [item("3", LONG.replace("velocity", "velocitv"), { printedAnswer: "6" }), item("4", "A new question about sets.", { conceptIds: [SETS] })]);
    expect(await confirmPaper(db, "alice", second, at(3))).toEqual({ ok: true, confirmed: 2, merged: 1 });

    const rows = await itemsOf(db, second);
    expect(rows.map((r) => [r.number, r.merged])).toEqual([["3", true], ["4", false]]);
    expect(rows[0]?.practiceId).toBe(orig?.questionId);
    // The printed answer went to the surviving item.
    expect((await listKeyEvidence(db, orig?.questionId ?? "")).map((e) => e.answer)).toEqual(["6"]);
    expect(rows[0]?.keyStatus).toBe("proposed");
    // Only survivors show up in the student's curriculum view.
    expect((await listVisibleExtraQuestions(db, "alice", CURRICULUM.id)).map((x) => x.id)).not.toContain(rows[0]?.questionId);
    expect(await canSeeQuestion(db, "alice", orig?.questionId ?? "")).toBe(true);
  });

  test("a different number in an otherwise identical question does not merge", async () => {
    const db = await setup();
    const first = await paperWith(db, "up1", [item("1", LONG)]);
    await confirmPaper(db, "alice", first, at(2));
    const second = await paperWith(db, "up2", [item("1", LONG.replace("12t", "13t"))]);
    expect(await confirmPaper(db, "alice", second, at(3))).toEqual({ ok: true, confirmed: 1, merged: 0 });
  });

  test("a confirmed item cannot be edited once another student holds it", async () => {
    const db = await setup();
    const paperId = await paperWith(db, "up1", [item("1", "Find i^2.")]);
    await confirmPaper(db, "alice", paperId, at(2));
    const [a] = await itemsOf(db, paperId);
    expect(await editPaperItem(db, "alice", a?.questionId ?? "", { prompt: "Find i^2 exactly." }, at(3))).toEqual({ ok: true });
    await db.insert(pastQuestionContribution).values({ id: "c-bob", questionId: a?.questionId ?? "", userId: "bob", number: "1", createdAt: at(4) });
    expect(await editPaperItem(db, "alice", a?.questionId ?? "", { prompt: "Find i^2 now." }, at(5))).toEqual({ ok: false, error: "shared" });
  });
});

describe("deleting an upload (D-21)", () => {
  test("a draft paper disappears entirely", async () => {
    const db = await setup();
    await paperWith(db, "up1", [item("1", "Find i^2.", { stemKey: "s" })], [{ key: "s", text: "stem" }]);
    expect(await releaseUploadItems(db, "alice", "up1", at(2))).toEqual({ removed: 1, withdrawn: 0, scrubbed: 0 });
    expect(await db.select().from(question)).toEqual([]);
    expect(await db.select().from(questionStem)).toEqual([]);
  });

  test("a confirmed item nobody else holds is scrubbed and retired, with its evidence removed", async () => {
    const db = await setup();
    const paperId = await paperWith(db, "up1", [item("1", "Find i^2.", { printedAnswer: "-1", stemKey: "s" })], [{ key: "s", text: "Secret stem" }]);
    await confirmPaper(db, "alice", paperId, at(2));
    const [a] = await itemsOf(db, paperId);
    const id = a?.questionId ?? "";
    expect(await withdrawKeyEvidence(db, { uploadId: "up1" }, at(3))).toBe(1);
    expect((await db.select().from(question).where(eq(question.id, id)))[0]?.keyStatus).toBe("unkeyed");
    expect(await releaseUploadItems(db, "alice", "up1", at(3))).toEqual({ removed: 0, withdrawn: 1, scrubbed: 1 });

    const [q] = await db.select().from(question).where(eq(question.id, id));
    const [pq] = await db.select().from(pastQuestion).where(eq(pastQuestion.questionId, id));
    expect([q?.prompt, q?.expectedAnswer, q?.options]).toEqual(["", null, null]);
    expect(pq?.scrubbedAt).not.toBeNull();
    expect(pq?.stemId).toBeNull();
    expect(await db.select().from(questionStem)).toEqual([]);
    expect(await db.select().from(questionKeyEvidence).where(eq(questionKeyEvidence.questionId, id))).toEqual([]);
    expect((await db.select().from(retiredQuestion)).map((r) => r.questionId)).toEqual([id]);
    expect(await canSeeQuestion(db, "alice", id)).toBe(false);
  });

  test("the retained question loses its weighted key when the last source is deleted", async () => {
    const db = await setup();
    const paperId = await paperWith(db, "up1", [
      item("1", "Define a set.", { itemType: "short_answer", printedAnswer: "a collection of objects" }),
    ]);
    await confirmPaper(db, "alice", paperId, at(2));
    const [itemRow] = await itemsOf(db, paperId);
    if (itemRow === undefined) throw new Error("Expected the confirmed question");
    const id = itemRow.questionId;
    const marking = { points: [{ id: "p1", description: "A detail from the private marking guide", marks: 2 }], partial_min: 1 };
    await addKeyEvidence(db, {
      questionId: id, source: "human", verdict: "verify", actorId: "bob", actorRole: "admin", value: { kind: "marking", scheme: marking },
    }, at(3));
    await withdrawKeyEvidence(db, { uploadId: "up1" }, at(4));
    const [before] = await db.select({ marking: question.keyMarking }).from(question).where(eq(question.id, id));
    expect(before?.marking).toEqual(marking);

    expect(await releaseUploadItems(db, "alice", "up1", at(4))).toEqual({ removed: 0, withdrawn: 1, scrubbed: 1 });
    const [after] = await db.select({ marking: question.keyMarking, rubric: question.rubric, status: question.keyStatus }).from(question).where(eq(question.id, id));
    expect(after).toEqual({ marking: null, rubric: null, status: "unkeyed" });
    expect(await listKeyEvidence(db, id)).toEqual([]);
  });

  test("an item another student still holds keeps its text", async () => {
    const db = await setup();
    const paperId = await paperWith(db, "up1", [item("1", "Find i^2.")]);
    await confirmPaper(db, "alice", paperId, at(2));
    const [a] = await itemsOf(db, paperId);
    await db.insert(pastQuestionContribution).values({ id: "c-bob", questionId: a?.questionId ?? "", userId: "bob", number: "1", createdAt: at(3) });
    expect(await releaseUploadItems(db, "alice", "up1", at(4))).toEqual({ removed: 0, withdrawn: 1, scrubbed: 0 });
    const [q] = await db.select().from(question).where(eq(question.id, a?.questionId ?? ""));
    expect(q?.prompt).toBe("Find i^2.");
    expect(await db.select().from(retiredQuestion)).toEqual([]);
  });

  test("deleting the first of two papers with the same question keeps it for the second", async () => {
    const db = await setup();
    const first = await paperWith(db, "up1", [item("1", LONG)]);
    await confirmPaper(db, "alice", first, at(2));
    const [orig] = await itemsOf(db, first);
    const second = await paperWith(db, "up2", [item("5", LONG)]);
    expect(await confirmPaper(db, "alice", second, at(3))).toEqual({ ok: true, confirmed: 1, merged: 1 });

    await releaseUploadItems(db, "alice", "up1", at(4));
    const [q] = await db.select().from(question).where(eq(question.id, orig?.questionId ?? ""));
    expect(q?.prompt).toBe(LONG);
    expect(await canSeeQuestion(db, "alice", orig?.questionId ?? "")).toBe(true);
    expect((await itemsOf(db, second))[0]).toMatchObject({ number: "5", merged: true, practiceId: orig?.questionId });

    await releaseUploadItems(db, "alice", "up2", at(5));
    expect((await db.select().from(question).where(eq(question.id, orig?.questionId ?? "")))[0]?.prompt).toBe("");
    expect(await canSeeQuestion(db, "alice", orig?.questionId ?? "")).toBe(false);
    // The merged-away row is scrubbed too.
    expect((await db.select().from(pastQuestion).where(and(eq(pastQuestion.moduleId, "m-mth101"), eq(pastQuestion.number, "5"))))[0]?.scrubbedAt).not.toBeNull();
  });

  test("deleting one confirmed item withdraws only the student's claim", async () => {
    const db = await setup();
    const paperId = await paperWith(db, "up1", [item("1", "Find i^2."), item("2", "Find i^3.")]);
    await confirmPaper(db, "alice", paperId, at(2));
    const [a, b] = await itemsOf(db, paperId);
    expect(await deletePaperItem(db, "alice", a?.questionId ?? "", at(3))).toEqual({ ok: true });
    expect(await canSeeQuestion(db, "alice", a?.questionId ?? "")).toBe(false);
    expect(await canSeeQuestion(db, "alice", b?.questionId ?? "")).toBe(true);
    expect((await getPaperForUser(db, "alice", paperId))?.itemCount).toBe(1);
  });
});

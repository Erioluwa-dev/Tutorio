import { describe, expect, test } from "bun:test";
import { recursionCurriculum } from "@tutorio/content";
import {
  adminOverview,
  contentReport,
  course,
  decideContentReport,
  learningSession,
  listOpenContentReports,
  seedCurriculum,
  submitContentReport,
  upsertStudyNote,
  user,
  type ContentReportInput,
  type Db,
} from "./index";
import { createTestDb } from "./testing";

const T0 = new Date("2026-03-01T12:00:00Z");
const DAY = 86_400_000;
const limit = { perDay: 3, since: new Date(T0.getTime() - DAY) };

const noteContent = {
  schemaVersion: 1 as const,
  tldr: "Base cases stop the recursion.",
  keyIdeas: ["A base case needs no recursive call."],
  workedExample: null,
  pitfalls: [],
  tryNext: null,
  evidence: {
    masteryState: "DEVELOPING" as const,
    attemptsCounted: 0,
    correct: 0,
    independentCorrect: 0,
    transferCorrect: 0,
    lastAttemptAt: null,
    activeMisconceptions: 0,
    asOf: T0.toISOString(),
  },
  sources: { curriculumVersion: recursionCurriculum.version, questionIds: [], misconceptionIds: [] },
  fallback: false,
};

async function setup(): Promise<{ db: Db; aliceNote: string }> {
  const db = await createTestDb();
  await seedCurriculum(db, recursionCurriculum);
  await db.insert(user).values([
    { id: "alice", name: "Alice", email: "alice@example.com" },
    { id: "bob", name: "Bob", email: "bob@example.com" },
  ]);
  for (const u of ["alice", "bob"]) {
    await db.insert(course).values({ id: `course-${u}`, userId: u, curriculumId: recursionCurriculum.id });
    await db
      .insert(learningSession)
      .values({ id: `s-${u}`, userId: u, courseId: `course-${u}`, targetConceptId: "base-case", state: "TEACHING", sessionData: {} as never });
  }
  const note = await upsertStudyNote(db, "alice", { conceptId: "base-case", content: noteContent, groundedHash: "h" }, T0);
  return { db, aliceNote: note.id };
}

const teaching = (over: Partial<ContentReportInput> = {}): ContentReportInput => ({
  kind: "teaching",
  targetKey: "teaching:s-alice:base-case",
  sessionId: "s-alice",
  conceptId: "base-case",
  noteId: null,
  excerpt: null,
  reason: "incorrect",
  note: null,
  ...over,
});

describe("content reports", () => {
  test("a report is stored once per student and target; repeats change nothing", async () => {
    const { db } = await setup();
    expect(await submitContentReport(db, "alice", teaching({ note: "It says 5" }), limit, T0)).toBe("created");
    expect(await submitContentReport(db, "alice", teaching({ reason: "unclear" }), limit, T0)).toBe("duplicate");
    expect(await db.select().from(contentReport)).toHaveLength(1);
    // A different target by the same student is a separate report.
    expect(await submitContentReport(db, "alice", teaching({ kind: "tutor", targetKey: "tutor:s-alice:abc", excerpt: "A reply" }), limit, T0)).toBe("created");
  });

  test("reports are scoped per student", async () => {
    const { db } = await setup();
    expect(await submitContentReport(db, "alice", teaching(), limit, T0)).toBe("created");
    // Bob can file the same target key about his own session; he cannot name Alice's session.
    expect(await submitContentReport(db, "bob", teaching({ sessionId: "s-bob" }), limit, T0)).toBe("created");
    expect(await submitContentReport(db, "bob", teaching({ targetKey: "teaching:other", sessionId: "s-alice" }), limit, T0)).toBe("not_found");
    expect(await submitContentReport(db, "ghost", teaching(), limit, T0)).toBe("not_found");
  });

  test("a note must be the student's own, and the concept must exist", async () => {
    const { db, aliceNote } = await setup();
    const notes = { kind: "notes" as const, targetKey: `notes:${aliceNote}`, sessionId: null, noteId: aliceNote, excerpt: "A base case needs no recursive call." };
    expect(await submitContentReport(db, "bob", teaching(notes), limit, T0)).toBe("not_found");
    expect(await submitContentReport(db, "alice", teaching({ ...notes, conceptId: "no-such-concept" }), limit, T0)).toBe("not_found");
    expect(await submitContentReport(db, "alice", teaching(notes), limit, T0)).toBe("created");
  });

  test("the daily limit counts decided reports too", async () => {
    const { db } = await setup();
    for (const i of [1, 2, 3]) {
      expect(await submitContentReport(db, "alice", teaching({ targetKey: `teaching:${String(i)}` }), limit, T0)).toBe("created");
    }
    expect(await submitContentReport(db, "alice", teaching({ targetKey: "teaching:4" }), limit, T0)).toBe("limit");
    // Reports older than the window do not count.
    const later = new Date(T0.getTime() + 2 * DAY);
    expect(await submitContentReport(db, "alice", teaching({ targetKey: "teaching:5" }), { perDay: 3, since: new Date(later.getTime() - DAY) }, later)).toBe("created");
  });

  test("the admin list shows open reports with context, oldest first, and leaves out decided ones", async () => {
    const { db, aliceNote } = await setup();
    await submitContentReport(db, "alice", teaching({ kind: "notes", targetKey: `notes:${aliceNote}`, sessionId: null, noteId: aliceNote, excerpt: "tldr", note: "Wrong" }), limit, T0);
    await submitContentReport(db, "bob", teaching({ kind: "tutor", targetKey: "tutor:s-bob:x", sessionId: "s-bob", excerpt: "The tutor said X", reason: "unclear" }), limit, new Date(T0.getTime() + 1000));
    const listed = await listOpenContentReports(db);
    expect(listed.map((r) => r.kind)).toEqual(["notes", "tutor"]);
    expect(listed[0]).toMatchObject({ noteSummary: "Base cases stop the recursion.", excerpt: "tldr", note: "Wrong", reason: "incorrect" });
    expect(listed[0]?.conceptName).not.toBeNull();
    expect(listed[1]).toMatchObject({ excerpt: "The tutor said X", noteSummary: null, sessionId: "s-bob" });
    expect(Object.keys(listed[0] ?? {})).not.toContain("userId");
    expect((await adminOverview(db, T0)).contentReports).toBe(2);

    const first = listed[0];
    if (first === undefined) throw new Error("expected a report");
    expect(await decideContentReport(db, first.id, "reviewed", "admin@example.com", T0)).toBe(true);
    expect(await decideContentReport(db, first.id, "dismissed", "admin@example.com", T0)).toBe(false);
    expect((await listOpenContentReports(db)).map((r) => r.kind)).toEqual(["tutor"]);
    const decided = (await db.select().from(contentReport)).find((r) => r.id === first.id);
    expect(decided).toMatchObject({ status: "reviewed", reviewer: "admin@example.com" });
    expect((await adminOverview(db, T0)).contentReports).toBe(1);
  });

  test("a student may report the same target again once the earlier report is decided", async () => {
    const { db } = await setup();
    await submitContentReport(db, "alice", teaching(), limit, T0);
    const [open] = await listOpenContentReports(db);
    if (open === undefined) throw new Error("expected a report");
    await decideContentReport(db, open.id, "dismissed", "admin@example.com", T0);
    expect(await submitContentReport(db, "alice", teaching(), limit, T0)).toBe("created");
  });
});

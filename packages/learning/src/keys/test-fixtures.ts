import { listKeyEvidence, materialUpload, module, pastPaper, pastQuestion, pastQuestionContribution, question, seedCurriculum, user, enqueueJob, type Db } from "@tutorio/db";
import { createTestDb } from "@tutorio/db/testing";
import type { AnswerType, CodeLanguage, Curriculum, KeyClass, Program } from "@tutorio/core";
import { eq } from "drizzle-orm";
import type { CodeRunner, RunOptions, RunResult } from "../sandbox";
import type { KeyDeps, KeyLimits } from "./pipeline";
import { contractOf, createKeyGateway } from "./test-gateway";

/** Test fixtures for the key pipeline tests (not exported from the package). */
export const T0 = new Date("2026-05-01T10:00:00Z");
export const CONCEPT = "mod-k:c1";
const CUR: Curriculum = {
  id: "mod-k",
  slug: "mod-k",
  title: "K",
  version: "1",
  status: "generated",
  concepts: [{ id: CONCEPT, curriculum_id: "mod-k", name: "C1", description: "d", prerequisite_concept_ids: [], difficulty: 2 }],
  questions: [],
  misconceptions: [],
};

export interface Fixture {
  db: Db;
  clock: { t: number };
  now: () => Date;
}

export async function fixture(): Promise<Fixture> {
  const db = await createTestDb();
  await seedCurriculum(db, CUR);
  await db.insert(user).values(["alice", "bob"].map((id) => ({ id, name: id, email: `${id}@example.com` })));
  await db.insert(module).values({ id: "m1", institution: "UNILAG", programme: "CS", level: 100, semester: "first", code: "MTH101", title: "Maths", topics: [], domain: "math" });
  await db.insert(materialUpload).values({ id: "up-paper", userId: "alice", moduleId: "m1", kind: "past_paper", fileName: "2022.pdf", mimeType: "application/pdf", sizeBytes: 1, storageKey: "k1", status: "ready" });
  await db.insert(pastPaper).values({ id: "paper-1", uploadId: "up-paper", userId: "alice", moduleId: "m1", status: "confirmed" });
  const clock = { t: T0.getTime() };
  return { db, clock, now: () => new Date((clock.t += 1000)) };
}

export interface ItemOpts {
  keyClass?: KeyClass;
  answerType?: AnswerType;
  options?: { id: string; text: string }[];
  prompt?: string;
  marks?: number | null;
  status?: "unkeyed" | "proposed" | "verified" | "disputed";
  confirmed?: boolean;
  needsDiagram?: boolean;
  number?: string;
  language?: CodeLanguage;
}

let position = 1;
export async function addItem(db: Db, id: string, o: ItemOpts = {}): Promise<void> {
  const keyClass = o.keyClass ?? "closed";
  await db.insert(question).values({
    id,
    curriculumId: CUR.id,
    conceptIds: [CONCEPT],
    variantGroup: `pp-${id}`,
    difficulty: 3,
    answerType: o.answerType ?? (keyClass === "open" ? "free_text" : "exact_value"),
    prompt: o.prompt ?? `What is the capital of the item ${id}?`,
    options: o.options ?? null,
    isTransfer: false,
    source: "past_paper",
    verificationTier: "unverified",
    keyStatus: o.status ?? "unkeyed",
    language: o.language ?? "python",
    position: position++,
  });
  await db.insert(pastQuestion).values({
    questionId: id,
    moduleId: "m1",
    sourceKind: "past_paper",
    itemType: keyClass === "open" ? "short_answer" : o.answerType === "multiple_choice" ? "mcq" : "exact_value",
    keyClass,
    number: o.number ?? "1",
    marks: o.marks ?? null,
    fingerprint: `fp-${id}`,
    simhash: "0",
    numberTokens: "",
    confirmedAt: o.confirmed === false ? null : T0,
    needsDiagram: o.needsDiagram ?? false,
  });
  await db.insert(pastQuestionContribution).values({ id: `c-${id}`, questionId: id, userId: "alice", paperId: "paper-1", uploadId: "up-paper", number: o.number ?? "1" });
}

/** A fake sandbox: answers each program with `respond`, and records what it was asked to run. */
export function fakeRunner(respond: (p: Program, opts: RunOptions | undefined) => RunResult, languages: CodeLanguage[] = ["python", "c"]) {
  const ran: { program: Program; options: RunOptions | undefined }[] = [];
  const runner: CodeRunner = {
    supports: (l) => languages.includes(l),
    run: (programs, options) => {
      for (const program of programs) ran.push({ program, options });
      return Promise.resolve(programs.map((p) => respond(p, options)));
    },
  };
  return { runner, ran };
}

export function makeDeps(f: Fixture, gw: ReturnType<typeof createKeyGateway>, extra: { codeRunner?: CodeRunner | null; limits?: Partial<KeyLimits> } = {}): KeyDeps {
  return {
    db: f.db,
    gateway: gw.gateway,
    now: f.now,
    jobs: { enqueue: (input) => enqueueJob(f.db, input, f.now()) },
    codeRunner: extra.codeRunner ?? null,
    ...(extra.limits !== undefined && { limits: extra.limits }),
  };
}

export const keyOf = async (db: Db, id: string) => {
  const [r] = await db.select({ status: question.keyStatus, rule: question.keyRule, expected: question.expectedAnswer, rubric: question.rubric }).from(question).where(eq(question.id, id));
  return r;
};
export const evidenceOf = async (db: Db, id: string) =>
  (await listKeyEvidence(db, id)).filter((e) => e.withdrawnAt === null).map((e) => ({ source: e.source, verdict: e.verdict, answer: e.answer, provider: e.provider, target: e.targetKey !== null }));

export const solveOut = (answer: string, unsure = false) => contractOf({ answer, unsure, working: "step" });
export const review = (verdict: "approve" | "reject" | "unsure") => contractOf({ verdict, reason: "Checked against the question." });


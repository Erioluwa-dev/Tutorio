import { describe, expect, test } from "bun:test";
import { recursionCurriculum } from "@tutorio/content";
import type { Curriculum, MathChecker, MathVerdict, Question } from "@tutorio/core";
import { listUserAttempts, seedCurriculum, user } from "@tutorio/db";
import { createTestDb } from "@tutorio/db/testing";
import { createLearningService } from "./index";
import type { CodeRunner, RunResult } from "./sandbox";
import { createFakeGateway } from "./test-support";
import type { Result } from "./types";

// Every question of the first concept becomes the same kind of tool-graded question, so whichever the
// diagnostic picks, the answer goes through the new grading path.
function curriculumWith(change: Partial<Question>): Curriculum {
  return {
    ...recursionCurriculum,
    questions: recursionCurriculum.questions.map((q) =>
      q.concept_ids.includes("functions") ? { ...q, answer_type: "exact_value", options: undefined, ...change } : q,
    ),
  };
}

function expectOk<T>(r: Result<T>): T {
  if (!r.ok) throw new Error(`${r.error.code}: ${r.error.message}`);
  return r.value;
}

async function firstAttempt(opts: { curriculum: Curriculum; response: string; codeRunner?: CodeRunner; mathChecker?: MathChecker }) {
  const db = await createTestDb();
  await seedCurriculum(db, opts.curriculum);
  await db.insert(user).values({ id: "alice", name: "alice", email: "alice@example.com" });
  const svc = createLearningService({
    db,
    gateway: createFakeGateway().gateway,
    curriculumSlug: recursionCurriculum.slug,
    now: () => new Date("2026-01-01T00:00:00Z"),
    codeRunner: opts.codeRunner ?? null,
    mathChecker: opts.mathChecker ?? null,
  });
  const courseId = expectOk(await svc.startCourse("alice", { curriculumSlug: recursionCurriculum.slug, selfReportedConfidence: "low" }));
  const sessionId = expectOk(await svc.startSession("alice", { courseId, targetConceptId: "functions" }));
  const view = expectOk(await svc.getView("alice", sessionId));
  if (view.kind !== "diagnostic_question") throw new Error(`expected a diagnostic question, got ${view.kind}`);
  expectOk(await svc.submitAnswer("alice", sessionId, { questionId: view.question.id, response: opts.response, selfReportedConfidence: "high" }));
  const [attempt] = await listUserAttempts(db, "alice", { limit: 1 });
  return attempt;
}

const verdict = (v: MathVerdict): MathChecker => ({ check: () => Promise.resolve(v) });
const runs = (result: RunResult): CodeRunner => ({ run: (programs) => Promise.resolve(programs.map(() => result)) });

describe("learning service: tool-graded answers", () => {
  const maths = curriculumWith({ expected_answer: "2x+2" });

  test("an equivalent maths form is graded correct", async () => {
    expect((await firstAttempt({ curriculum: maths, response: "2(x+1)", mathChecker: verdict("equivalent") }))?.outcome).toBe("correct");
  });

  test("without a checker, or when it says no, the answer stays incorrect", async () => {
    expect((await firstAttempt({ curriculum: maths, response: "2(x+1)" }))?.outcome).toBe("incorrect");
    expect((await firstAttempt({ curriculum: maths, response: "2x+3", mathChecker: verdict("not_equivalent") }))?.outcome).toBe("incorrect");
  });

  const program = curriculumWith({ answer_type: "code", expected_answer: "1\n2" });

  test("student code whose output matches the key is correct", async () => {
    const a = await firstAttempt({ curriculum: program, response: "print(1)\nprint(2)", codeRunner: runs({ ok: true, stdout: "1\n2\n\n" }) });
    expect(a?.outcome).toBe("correct");
  });

  test("code that errors or times out is incorrect, not a crash", async () => {
    expect((await firstAttempt({ curriculum: program, response: "boom", codeRunner: runs({ ok: false, error: "NameError: x" }) }))?.outcome).toBe("incorrect");
    expect((await firstAttempt({ curriculum: program, response: "while 1: pass", codeRunner: runs({ ok: false, error: "timed out or crashed" }) }))?.outcome).toBe("incorrect");
  });

  test("with no sandbox a code answer is not graded at all", async () => {
    expect((await firstAttempt({ curriculum: program, response: "print(1)" }))?.outcome).toBe("insufficient_evidence");
  });
});

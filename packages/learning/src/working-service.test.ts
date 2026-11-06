import { describe, expect, test } from "bun:test";
import { recursionCurriculum } from "@tutorio/content";
import type { CompareRule, Curriculum, MathChecker, MathVerdict, Question, StepResult } from "@tutorio/core";
import { attempt, seedCurriculum, user } from "@tutorio/db";
import { createTestDb } from "@tutorio/db/testing";
import { createLearningService } from "./index";
import { agentOutput, createFakeGateway } from "./test-support";
import type { FeedbackView, Result, SessionView } from "./types";

// T-010 through the service: the form note, the working verdicts, and the evidence the Error Analyzer receives.
function curriculumWith(grading: CompareRule): Curriculum {
  const change: Partial<Question> = { answer_type: "exact_value", options: undefined, expected_answer: "2x+2", grading };
  return {
    ...recursionCurriculum,
    questions: recursionCurriculum.questions.map((q) => (q.concept_ids.includes("functions") ? { ...q, ...change } : q)),
  };
}

function expectOk<T>(r: Result<T>): T {
  if (!r.ok) throw new Error(`${r.error.code}: ${r.error.message}`);
  return r.value;
}

interface Fakes {
  verdict: MathVerdict;
  steps?: StepResult[] | "throw";
}

function checker(f: Fakes): MathChecker {
  return {
    check: () => Promise.resolve(f.verdict),
    checkWorking: ({ lines }) => {
      if (f.steps === "throw") return Promise.reject(new Error("timed out"));
      return Promise.resolve(f.steps ?? lines.map((_, i) => ({ line: i + 1, verdict: "unchecked" as const })));
    },
  };
}

async function toPractice(f: Fakes, grading: CompareRule = {}) {
  const db = await createTestDb();
  const curriculum = curriculumWith(grading);
  await seedCurriculum(db, curriculum);
  await db.insert(user).values({ id: "alice", name: "alice", email: "alice@example.com" });
  const fake = createFakeGateway();
  const svc = createLearningService({
    db,
    gateway: fake.gateway,
    curriculumSlug: recursionCurriculum.slug,
    now: () => new Date("2026-01-01T00:00:00Z"),
    codeRunner: null,
    // Diagnostic answers are all wrong: the checker says "not equivalent" until practice starts.
    mathChecker: checker({ verdict: "not_equivalent" }),
  });
  fake.script("teacher.explain", { out: agentOutput({ explanation: "Here is the idea. Now try a question." }) });
  const courseId = expectOk(await svc.startCourse("alice", { curriculumSlug: recursionCurriculum.slug, selfReportedConfidence: "low" }));
  const sessionId = expectOk(await svc.startSession("alice", { courseId, targetConceptId: "functions" }));
  let view: SessionView = expectOk(await svc.getView("alice", sessionId));
  while (view.kind === "diagnostic_question") {
    view = expectOk(await svc.submitAnswer("alice", sessionId, { questionId: view.question.id, response: "zzz", selfReportedConfidence: "low" }));
  }
  expect(view.kind).toBe("teaching");
  view = expectOk(await svc.continue("alice", sessionId));
  if (view.kind !== "practice_question") throw new Error(`expected practice, got ${view.kind}`);
  expect(view.question.acceptsWorking).toBe(true);
  // Practice uses the checker under test.
  const practising = createLearningService({
    db,
    gateway: fake.gateway,
    curriculumSlug: recursionCurriculum.slug,
    now: () => new Date("2026-01-01T00:10:00Z"),
    codeRunner: null,
    mathChecker: checker(f),
  });
  const questionId = view.question.id;
  const submit = async (response: string, working?: string): Promise<FeedbackView> => {
    const out = expectOk(
      await practising.submitAnswer("alice", sessionId, {
        questionId: questionId,
        response,
        selfReportedConfidence: "high",
        ...(working !== undefined && { working }),
      }),
    );
    if (out.kind !== "feedback") throw new Error(`expected feedback, got ${out.kind}`);
    return out;
  };
  const attempts = async () => (await db.select().from(attempt)).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  return { submit, fake, attempts };
}

const STEPS: StepResult[] = [
  { line: 1, verdict: "unchecked" },
  { line: 2, verdict: "valid", from: 1 },
  { line: 3, verdict: "invalid", from: 2 },
];
const WORKING = "2x+3=7\n2x=4\nx=3";

describe("T-010 through the service", () => {
  test("the right value in the wrong form is partly correct, with a note and no Error Analyzer call", async () => {
    const t = await toPractice({ verdict: "equivalent_wrong_form" }, { form: "expanded" });
    const fb = await t.submit("2(x+1)");
    expect(fb.outcome).toBe("partially_correct");
    expect(fb.whatWasRight).toBe("Your value is right.");
    expect(fb.whatWasWrong).toContain("expanded form");
    expect(t.fake.callsFor("error_analyzer")).toHaveLength(0);
    expect((await t.attempts())[0]?.outcome).toBe("partially_correct");
  });

  test("a wrong final answer: the first invalid step is named, recorded, and passed to the Error Analyzer as fenced evidence", async () => {
    const t = await toPractice({ verdict: "not_equivalent", steps: STEPS });
    t.fake.script("error_analyzer", {
      out: agentOutput({ error_type: "procedural", misconception_type_id: null, explanation: "The last step changed the value.", next_correction: "Redo the last step." }),
    });
    const fb = await t.submit("3", WORKING);
    expect(fb.outcome).toBe("incorrect");
    expect(fb.whatWasWrong).toContain("Line 3 doesn't follow from line 2.");
    const call = t.fake.callsFor("error_analyzer")[0];
    expect(call?.user).toContain("<<<DATA student-working>>>");
    expect(call?.user).toContain("Line 3 [invalid]: x=3");
    expect(call?.user).toContain("line 3 is the first step that does not follow from line 2");
    const [attempt] = await t.attempts();
    expect(attempt?.working?.text).toBe(WORKING);
    expect(attempt?.working?.steps.map((s) => s.verdict)).toEqual(["unchecked", "valid", "invalid"]);
  });

  test("working never turns a correct final answer into an incorrect one", async () => {
    const t = await toPractice({ verdict: "equivalent", steps: STEPS });
    const fb = await t.submit("2x+2", WORKING);
    expect(fb.outcome).toBe("correct");
    expect(fb.whatWasWrong).toContain("check your working: line 3 doesn't follow from line 2.");
    expect(t.fake.callsFor("error_analyzer")).toHaveLength(0);
  });

  test("a sandbox failure leaves every step unchecked and the outcome untouched", async () => {
    const t = await toPractice({ verdict: "equivalent", steps: "throw" });
    const fb = await t.submit("2x+2", WORKING);
    expect(fb.outcome).toBe("correct");
    expect(fb.whatWasWrong).toBeNull();
    expect((await t.attempts())[0]?.working?.steps.map((s) => s.verdict)).toEqual(["unchecked", "unchecked", "unchecked"]);
  });

  test("no working, no record", async () => {
    const t = await toPractice({ verdict: "equivalent" });
    await t.submit("2x+2");
    expect((await t.attempts())[0]?.working).toBeNull();
  });
});

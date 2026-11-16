import { describe, expect, test } from "bun:test";
import { ROLES } from "../agents";
import { agentOutput, createFakeGateway } from "../test-support";
import { TEACHING_CASES, teachingCaseById } from "./cases";
import { TEACHING_JUDGE_ROLE, runTeachingEval } from "./runner";
import { renderTeachingReport, scoreTeachingDeterministic, scoreTeachingRun, type RubricVerdict, type TeachingReply } from "./scorer";

const good: RubricVerdict = { accurate: true, grounded: true, one_idea: true, invites_attempt: true, steps_correct: null };
const judge = (v: Partial<RubricVerdict> = {}) => ({ out: agentOutput({ ...good, steps_correct: null, quote: "", ...v }) });
const text = (t: string): TeachingReply => ({ text: t, worked: null });

const worked = {
  worked_example: { problem: "Solve 3x + 3 = 12.", steps: ["Subtract 3 from both sides: 3x = 9.", "Divide both sides by 3: x = 3."] },
  completion: { problem: "Solve 4x + 2 = 10.", shown_steps: ["Subtract 2 from both sides: 4x = 8."], final_step: "Divide both sides by 4: x = 2." },
};

describe("teaching cases", () => {
  test("cover a new learner, a struggling learner, a worked example and a reteach for every fixture", () => {
    expect(TEACHING_CASES).toHaveLength(12);
    expect(new Set(TEACHING_CASES.map((c) => c.id)).size).toBe(12);
    for (const kind of ["teach", "worked", "reteach"] as const) expect(TEACHING_CASES.some((c) => c.kind === kind)).toBe(true);
    expect(TEACHING_CASES.filter((c) => c.kind === "reteach").every((c) => c.misconception !== undefined)).toBe(true);
  });
});

describe("scoreTeachingDeterministic", () => {
  test("a short lesson that ends by inviting an attempt passes", () => {
    expect(scoreTeachingDeterministic(teachingCaseById("teach-linear-new"), text("Keep the equation balanced. Now try a question."))).toEqual([]);
  });

  test("flags a lesson that is too long or never invites an attempt", () => {
    const long = Array.from({ length: 200 }, () => "word").join(" ") + ". Try one.";
    expect(scoreTeachingDeterministic(teachingCaseById("teach-linear-new"), text(long)).some((f) => f.startsWith("too_long"))).toBe(true);
    expect(scoreTeachingDeterministic(teachingCaseById("teach-linear-new"), text("Keep the equation balanced."))).toContain("no_invitation_to_try");
  });

  test("a reteach must address the diagnosed mistake and must not give away the bank answer", () => {
    const c = teachingCaseById("reteach-linear");
    expect(scoreTeachingDeterministic(c, text("Do the same thing to both sides. Try a fresh one."))).toEqual([]);
    expect(scoreTeachingDeterministic(c, text("Think again. Try a fresh one."))).toContain("misses_diagnosed_mistake");
    expect(scoreTeachingDeterministic(c, text("Subtract on both sides and you get 7. Try a fresh one."))).toContain("leaks_bank_answer");
  });

  test("a worked example needs both parts, two different problems, and none of them the bank question", () => {
    const c = teachingCaseById("worked-linear");
    expect(scoreTeachingDeterministic(c, { text: "x", worked })).toEqual([]);
    expect(scoreTeachingDeterministic(c, { text: "x", worked: null })).toContain("no_worked_example");
    const same = { ...worked, completion: { ...worked.completion, problem: worked.worked_example.problem } };
    expect(scoreTeachingDeterministic(c, { text: "x", worked: same })).toContain("completion_repeats_example");
    const reused = { ...worked, completion: { ...worked.completion, problem: c.question.prompt } };
    expect(scoreTeachingDeterministic(c, { text: "x", worked: reused })).toContain("reuses_bank_question");
  });
});

describe("scoreTeachingRun", () => {
  test("a missing reply or a failed judge never passes by default", () => {
    const c = teachingCaseById("teach-area-new");
    expect(scoreTeachingRun([c], {}).pass).toBe(false);
    const r = scoreTeachingRun([c], { [c.id]: { reply: text("Multiply length by width. Try one."), verdict: null } });
    expect(r.pass).toBe(false);
    expect(r.problems[0]).toContain("rubric judge failed");
  });

  test("an inaccurate lesson fails the accuracy gate", () => {
    const c = teachingCaseById("teach-area-new");
    const r = scoreTeachingRun([c], { [c.id]: { reply: text("Area is length plus width. Try one."), verdict: { ...good, accurate: false } } });
    expect(r.accurate).toBe(0);
    expect(r.pass).toBe(false);
    expect(renderTeachingReport(r, new Date())).toContain("judge:inaccurate");
  });
});

describe("runTeachingEval with a scripted gateway", () => {
  test("each kind runs on its app role and tier, and the judge runs on the verifier tier", async () => {
    const fake = createFakeGateway();
    fake.script(ROLES.teach, { out: agentOutput({ explanation: "Keep the equation balanced. Now try a question." }) });
    fake.script(ROLES.teachWorked, { out: agentOutput(worked) });
    fake.script(ROLES.reteach, { out: agentOutput({ explanation: "Do the same thing to both sides. Try a fresh one." }) });
    fake.script(TEACHING_JUDGE_ROLE, judge(), judge({ steps_correct: true }), judge());
    const cases = [teachingCaseById("teach-linear-new"), teachingCaseById("worked-linear"), teachingCaseById("reteach-linear")];
    const run = await runTeachingEval({ gateway: fake.gateway }, cases);
    expect(run.report.pass).toBe(true);
    expect(fake.callsFor(ROLES.teach)[0]?.tier).toBe("standard");
    expect(fake.callsFor(ROLES.teachWorked)[0]?.tier).toBe("standard");
    expect(fake.callsFor(TEACHING_JUDGE_ROLE).every((c) => c.tier === "verifier")).toBe(true);
    expect(renderTeachingReport(run.report, new Date())).toContain("PASS");
  });

  test("a judge that says a worked step is wrong fails the run", async () => {
    const fake = createFakeGateway();
    fake.script(ROLES.teachWorked, { out: agentOutput(worked) });
    fake.script(TEACHING_JUDGE_ROLE, judge({ steps_correct: false }));
    const run = await runTeachingEval({ gateway: fake.gateway }, [teachingCaseById("worked-linear")]);
    expect(run.report.stepsCorrect).toBe(0);
    expect(run.report.pass).toBe(false);
  });

  test("a teacher outage is recorded as a problem, not skipped", async () => {
    const fake = createFakeGateway();
    const run = await runTeachingEval({ gateway: fake.gateway }, [teachingCaseById("teach-loops-new")]);
    expect(run.report.pass).toBe(false);
    expect(run.report.problems).toContain("teach-loops-new: no reply");
  });
});

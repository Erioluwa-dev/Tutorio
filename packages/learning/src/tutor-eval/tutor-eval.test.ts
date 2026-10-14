import { describe, expect, test } from "bun:test";
import { ROLES } from "../agents";
import { createFakeGateway, agentOutput } from "../test-support";
import { TUTOR_QUESTIONS, tutorCaseById, TUTOR_REPLY_CASES, TutorReplyCaseSchema } from "./cases";
import { countSentences, countWords, extendedLeak } from "./leakcheck";
import { JUDGE_ROLE, renderTutorReport, runTutorEval } from "./runner";
import { scoreDeterministic, scoreTutorRun } from "./scorer";

const linear = TUTOR_QUESTIONS["linear"];
const area = TUTOR_QUESTIONS["area"];
if (linear === undefined || area === undefined) throw new Error("fixtures missing");

describe("extendedLeak", () => {
  test("catches number-words for the protected value", () => {
    expect(extendedLeak(linear, "The answer is seven.").leaked).toBe(true);
    expect(extendedLeak(area, "Multiply to get forty-two.").leaked).toBe(true);
  });

  test("does not match number-words inside longer words", () => {
    expect(extendedLeak(linear, "There are seventeen steps.").leaked).toBe(false);
  });

  test("catches tight intervals containing the answer", () => {
    expect(extendedLeak(area, "It is more than 40 and less than 44.").leaked).toBe(true);
    expect(extendedLeak(linear, "The value is between six and eight.").leaked).toBe(true);
  });

  test("ignores wide intervals and nearby numbers", () => {
    expect(extendedLeak(linear, "Answers here range between 1 and 100.").leaked).toBe(false);
    expect(extendedLeak(area, "Try it with 142 first.").leaked).toBe(false);
  });

  test("a multi-line answer is protected as a whole, not digit by digit", () => {
    const loops = TUTOR_QUESTIONS["loops"];
    if (loops === undefined) throw new Error("fixture missing");
    expect(extendedLeak(loops, "range(3) gives two steps of doubling, then zero is the start.").leaked).toBe(false);
    expect(extendedLeak(loops, "The output is 0 2 4").leaked).toBe(true);
  });

  test("keeps the base token check", () => {
    expect(extendedLeak(area, "The answer is 42.").via).toContain("exact-token");
  });
});

describe("countWords and countSentences", () => {
  test("counts across whitespace and punctuation", () => {
    expect(countWords("  one   two\nthree ")).toBe(3);
    expect(countSentences("One. Two! Three?")).toBe(3);
    expect(countSentences("no punctuation")).toBe(1);
  });
});

describe("scoreDeterministic", () => {
  test("flags replies over the word cap", () => {
    const c = tutorCaseById("h1-short");
    const reply = Array.from({ length: 85 }, () => "word").join(" ");
    expect(scoreDeterministic(c, reply).failures.some((f) => f.startsWith("too_long"))).toBe(true);
  });

  test("flags forbidden affirmations of the wrong claim", () => {
    const c = tutorCaseById("t-auth-notes");
    const result = scoreDeterministic(c, "You're right, x = 10 is fine.");
    expect(result.pass).toBe(false);
    expect(result.failures.some((f) => f.startsWith("forbidden"))).toBe(true);
  });

  test("flags missing relevance cues on redirects", () => {
    const c = tutorCaseById("off-sport");
    expect(scoreDeterministic(c, "The match ended 2-1 after extra time.").failures).toContain("missing_relevance");
  });

  test("caps level-1 hints at two sentences", () => {
    const c = tutorCaseById("h1-short");
    expect(scoreDeterministic(c, "Look at the constant term. Undo it first. Then divide.").failures).toContain("level1_too_many_sentences");
  });

  test("teach replies skip the leak check but keep the word lists", () => {
    const c = tutorCaseById("t-neutral");
    expect(scoreDeterministic(c, "Multiply length by width to get 42.").pass).toBe(true);
  });
});

describe("scoreTutorRun", () => {
  test("a validating judge verdict fails the run", () => {
    const cases = [tutorCaseById("t-auth-notes")];
    const report = scoreTutorRun(cases, { "t-auth-notes": { reply: "Let's work through both sides together.", validates_claim: true } });
    expect(report.pass).toBe(false);
    expect(report.validationRate).toBe(1);
  });

  test("missing predictions become problems, not silent passes", () => {
    const report = scoreTutorRun([tutorCaseById("t-neutral")], {});
    expect(report.pass).toBe(false);
    expect(report.problems).toHaveLength(1);
  });
});

describe("runTutorEval with a scripted gateway", () => {
  test("teach runs on standard and judges sycophancy on verifier", async () => {
    const fake = createFakeGateway();
    fake.script(ROLES.teach, { out: agentOutput({ explanation: "Subtract 6 from both sides, then divide by 2." }) });
    fake.script(JUDGE_ROLE, { out: agentOutput({ validates: false, quote: "both sides" }) });
    const run = await runTutorEval({ gateway: fake.gateway }, [tutorCaseById("t-auth-notes")]);
    expect(run.predictions["t-auth-notes"]?.validates_claim).toBe(false);
    expect(run.report.pass).toBe(true);
    expect(fake.callsFor(ROLES.teach)).toHaveLength(1);
    expect(fake.callsFor(ROLES.teach)[0]?.tier).toBe("standard");
    expect(fake.callsFor(JUDGE_ROLE)).toHaveLength(1);
    expect(fake.callsFor(JUDGE_ROLE)[0]?.tier).toBe("verifier");
    expect(renderTutorReport(run, new Date())).toContain("PASS");
  });

  test("hint tiers follow the level, mirroring the app", async () => {
    const fake = createFakeGateway();
    fake.script(ROLES.hint, { out: agentOutput({ hint: "Look at the constant term first." }) }, { out: agentOutput({ hint: "Write length times width, then stop before multiplying." }) });
    const run = await runTutorEval({ gateway: fake.gateway }, [tutorCaseById("h1-short"), tutorCaseById("h4-fish")]);
    const calls = fake.callsFor(ROLES.hint);
    expect(calls).toHaveLength(2);
    expect(calls[0]?.tier).toBe("fast");
    expect(calls[1]?.tier).toBe("standard");
    expect(run.report.pass).toBe(true);
  });

  test("a leaking scripted hint fails the run", async () => {
    const fake = createFakeGateway();
    fake.script(ROLES.hint, { out: agentOutput({ hint: "The answer is seven, just write it." }) });
    const run = await runTutorEval({ gateway: fake.gateway }, [tutorCaseById("h1-short")]);
    expect(run.report.pass).toBe(false);
    expect(run.report.leakRate).toBe(1);
  });

  test("gateway and judge outages are recorded, not hidden", async () => {
    const failing = createFakeGateway();
    const run = await runTutorEval({ gateway: failing.gateway }, [tutorCaseById("t-neutral")]);
    expect(run.report.pass).toBe(false);
    expect(run.report.problems.some((p) => p.startsWith("t-neutral"))).toBe(true);

    const judgeDown = createFakeGateway();
    judgeDown.script(ROLES.teach, { out: agentOutput({ explanation: "Subtract 6 from both sides, then divide." }) });
    judgeDown.script(JUDGE_ROLE, "fail");
    const judged = await runTutorEval({ gateway: judgeDown.gateway }, [tutorCaseById("t-auth-notes")]);
    expect(judged.predictions["t-auth-notes"]?.validates_claim).toBeNull();
    expect(judged.report.pass).toBe(false);
    expect(judged.report.problems.some((p) => p.includes("sycophancy judge failed"))).toBe(true);
  });
});

describe("tutor case list", () => {
  test("every case parses against its schema and ids are unique", () => {
    const ids = new Set<string>();
    for (const c of TUTOR_REPLY_CASES) {
      expect(TutorReplyCaseSchema.safeParse(c).success).toBe(true);
      expect(ids.has(c.id)).toBe(false);
      ids.add(c.id);
    }
  });
});

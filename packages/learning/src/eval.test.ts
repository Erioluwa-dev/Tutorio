import { describe, expect, test } from "bun:test";
import { RECURSION_DIAGNOSIS_CASES, RECURSION_EVALUATOR_CASES, recursionCurriculum } from "@tutorio/content";
import { renderEvalReport, runGoldenEval } from "./eval";
import { agentOutput, createFakeGateway } from "./test-support";

const evaluatorOutput = (c: (typeof RECURSION_EVALUATOR_CASES)[number], confidence = 0.9) =>
  agentOutput(
    {
      judgeable: c.judgeable,
      criteria: Object.entries(c.criteria).map(([id, verdict]) => ({ id, verdict })),
      mistakes_present: c.mistakes,
      reasoning_quality: "ok",
      what_was_right: "",
      what_was_wrong: "",
    },
    confidence,
  );

describe("golden eval runner", () => {
  test("a gateway that returns the labels scores a pass and reports each suite", async () => {
    const fake = createFakeGateway();
    // An unjudgeable answer is tried on the standard tier and then escalated, so it consumes two scripted outputs.
    for (const c of RECURSION_EVALUATOR_CASES) {
      fake.script("evaluator", { out: evaluatorOutput(c) });
      if (!c.judgeable) fake.script("evaluator", { out: evaluatorOutput(c) });
    }
    for (const c of RECURSION_DIAGNOSIS_CASES) {
      fake.script("error_analyzer", {
        out: agentOutput({ error_type: c.error_types[0], misconception_type_id: c.misconception_id, explanation: "why", next_correction: "try" }),
      });
    }
    const run = await runGoldenEval({ gateway: fake.gateway }, recursionCurriculum, RECURSION_EVALUATOR_CASES, RECURSION_DIAGNOSIS_CASES);
    expect(run.evaluator.missingPredictions).toEqual([]);
    expect(run.evaluator.outcomeAccuracy).toBe(1);
    expect(run.diagnosis.pass).toBe(true);
    expect(renderEvalReport(run, new Date("2026-10-11T00:00:00Z"))).toContain("Evaluator suite:");
  });

  test("a model outage grades nothing instead of crediting it", async () => {
    const fake = createFakeGateway();
    const cases = RECURSION_EVALUATOR_CASES.slice(0, 3);
    const run = await runGoldenEval({ gateway: fake.gateway }, recursionCurriculum, cases, []);
    expect(Object.values(run.evaluatorPredictions).every((p) => p.outcome === "insufficient_evidence")).toBe(true);
    expect(run.evaluator.pass).toBe(false);
  });

  test("an invented misconception id is discarded, as in the app", async () => {
    const fake = createFakeGateway();
    const target = RECURSION_DIAGNOSIS_CASES.find((c) => c.misconception_id === null);
    if (target === undefined) throw new Error("no null case");
    fake.script("error_analyzer", { out: agentOutput({ error_type: "conceptual", misconception_type_id: "mis-made-up", explanation: "why", next_correction: "try" }) });
    const run = await runGoldenEval({ gateway: fake.gateway }, recursionCurriculum, [], [target]);
    expect(run.diagnosisPredictions[target.id]?.misconception_id).toBeNull();
  });

  test("low confidence escalates to the reasoning tier", async () => {
    const fake = createFakeGateway();
    const c = RECURSION_EVALUATOR_CASES[0];
    if (c === undefined) throw new Error("no cases");
    fake.script("evaluator", { out: evaluatorOutput(c, 0.2) }, { out: evaluatorOutput(c, 0.9) });
    const run = await runGoldenEval({ gateway: fake.gateway }, recursionCurriculum, [c], []);
    expect(fake.callsFor("evaluator").map((x) => x.tier)).toEqual(["standard", "reasoning"]);
    expect(run.evaluatorPredictions[c.id]?.outcome).toBe("correct");
  });
});

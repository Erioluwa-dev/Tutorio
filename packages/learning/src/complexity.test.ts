import { describe, expect, test } from "bun:test";
import { ROLES, PlannerSchema } from "./agents";
import { KEY_ROLES } from "./keys/agents";
import { JUDGE_ROLE } from "./tutor-eval/runner";
import { TEACHING_JUDGE_ROLE } from "./teaching-eval/runner";
import { WORKING_PHOTO_ROLE } from "./working-photo/service";
import { COMPLEXITIES, ComplexitySchema, tierForComplexity } from "./complexity";
import { NOTES_EDITOR_ROLE, tierForRole } from "./tier-routing";

describe("tierForComplexity", () => {
  test("maps light, normal and hard to fast, standard and reasoning", () => {
    expect(tierForComplexity("light")).toBe("fast");
    expect(tierForComplexity("normal")).toBe("standard");
    expect(tierForComplexity("hard")).toBe("reasoning");
  });
});

describe("ComplexitySchema", () => {
  test("keeps the three labels", () => {
    for (const c of COMPLEXITIES) expect(ComplexitySchema.parse(c)).toBe(c);
  });

  test("anything else, or nothing, is normal", () => {
    for (const bad of ["easy", "HARD", "reasoning", "gpt-x", "", 3, null, {}, undefined]) expect(ComplexitySchema.parse(bad)).toBe("normal");
  });
});

describe("planner output", () => {
  const concept = { key: "a", name: "A", description: "d", prerequisite_keys: [], difficulty: 1, misconceptions: [] };
  const plan = (concepts: unknown[]) => ({
    result: { domain: "math", refusal: "", canonical_topic: "t", title: "T", concepts },
    evidence: [], confidence: 0.9, identified_uncertainties: [], recommended_next_action: null,
  });

  test("a concept's complexity is parsed, defaulted when missing and defaulted when unknown", () => {
    const out = PlannerSchema.parse(plan([{ ...concept, complexity: "hard" }, concept, { ...concept, complexity: "extreme" }]));
    expect(out.result.concepts.map((c) => c.complexity)).toEqual(["hard", "normal", "normal"]);
  });
});

describe("tierForRole", () => {
  test("a labelled role follows the label", () => {
    expect(tierForRole(ROLES.examiner, "light")).toBe("fast");
    expect(tierForRole(ROLES.templateAuthor, "hard")).toBe("reasoning");
    expect(tierForRole(ROLES.examiner, undefined)).toBe("standard");
  });

  test("the planner and the notes editor start on reasoning whatever the label", () => {
    for (const role of [ROLES.planner, NOTES_EDITOR_ROLE]) {
      for (const label of ["light", "normal", "hard", undefined] as const) expect(tierForRole(role, label)).toBe("reasoning");
    }
  });

  test("verifier and grading roles are never routed by the label", () => {
    const checking = [
      ROLES.evaluator, ROLES.errorAnalyzer, ROLES.entailment, ROLES.solver,
      ...Object.values(KEY_ROLES), WORKING_PHOTO_ROLE, TEACHING_JUDGE_ROLE, JUDGE_ROLE, "audit.verifier",
    ];
    for (const role of checking) {
      for (const label of ["light", "normal", "hard", undefined] as const) expect(tierForRole(role, label)).toBeNull();
    }
  });
});

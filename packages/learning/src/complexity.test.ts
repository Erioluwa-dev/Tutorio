import { describe, expect, test } from "bun:test";
import { ROLES, PlannerSchema } from "./agents";
import { KEY_ROLES } from "./keys/agents";
import { JUDGE_ROLE } from "./tutor-eval/runner";
import { TEACHING_JUDGE_ROLE } from "./teaching-eval/runner";
import { WORKING_PHOTO_ROLE } from "./working-photo/service";
import { COMPLEXITIES, ComplexitySchema, HARD_PERCENT, capHardLabels, tierForComplexity, type Complexity } from "./complexity";
import { NOTES_EDITOR_ROLE, NOTES_PLANNER_ROLE, tierForRole } from "./tier-routing";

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

  test("the planners and the notes editor start on reasoning whatever the label", () => {
    for (const role of [ROLES.planner, NOTES_PLANNER_ROLE, NOTES_EDITOR_ROLE]) {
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

describe("capHardLabels (hard-label cap)", () => {
  const tasks = (labels: (Complexity | undefined)[]) => labels.map((complexity, i) => ({ key: `t${String(i)}`, complexity }));
  const labelsOf = (out: { complexity?: Complexity | undefined }[]) => out.map((t) => t.complexity);

  test("at most 30% of the tasks, rounded up, keep hard; the first ones in plan order stay", () => {
    expect(HARD_PERCENT).toBe(30);
    const ten = tasks(Array.from({ length: 10 }, () => "hard" as const));
    expect(labelsOf(capHardLabels(ten))).toEqual(["hard", "hard", "hard", "normal", "normal", "normal", "normal", "normal", "normal", "normal"]);
    // ceil(0.3 * 4) = 2, ceil(0.3 * 1) = 1, ceil(0.3 * 7) = 3
    expect(capHardLabels(tasks(["hard", "hard", "hard", "hard"])).filter((t) => t.complexity === "hard")).toHaveLength(2);
    expect(capHardLabels(tasks(["hard"])).filter((t) => t.complexity === "hard")).toHaveLength(1);
    expect(capHardLabels(tasks(Array.from({ length: 7 }, () => "hard" as const))).filter((t) => t.complexity === "hard")).toHaveLength(3);
  });

  test("the share is of all tasks, not of the hard ones, and other labels are left as they are", () => {
    const out = capHardLabels(tasks(["light", "hard", "normal", "hard", "hard", "light", undefined, "hard", "normal", "normal"]));
    expect(labelsOf(out)).toEqual(["light", "hard", "normal", "hard", "hard", "light", undefined, "normal", "normal", "normal"]);
  });

  test("nothing changes when the plan is within the cap, and the input is not mutated", () => {
    const within = tasks(["hard", "normal", "normal", "light"]);
    expect(labelsOf(capHardLabels(within))).toEqual(["hard", "normal", "normal", "light"]);
    const over = tasks(["hard", "hard"]);
    capHardLabels(over);
    expect(labelsOf(over)).toEqual(["hard", "hard"]);
    expect(capHardLabels([])).toEqual([]);
  });
});

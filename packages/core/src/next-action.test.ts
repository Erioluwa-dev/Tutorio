import { describe, expect, test } from "bun:test";
import { recursionCurriculum as curriculum } from "./fixtures/recursion";
import type { MasteryState } from "./mastery";
import { recommendNextAction } from "./next-action";

const rec = (target: string, mastery: Record<string, MasteryState>) =>
  recommendNextAction({ curriculum, targetConceptId: target, mastery });

describe("recommendNextAction", () => {
  test.each(["UNKNOWN", "INTRODUCED", "REGRESSED"] as const)("offers the destination for a %s external prerequisite", (state) => {
    const externalPrerequisites = { "base-case": [{ conceptId: "sets", moduleId: "mth101" }] };
    expect(recommendNextAction({ curriculum, targetConceptId: "base-case", mastery: { "call-stack": "DEVELOPING", sets: state }, externalPrerequisites }))
      .toMatchObject({ action: "prerequisite_check", concept_id: "sets", module_id: "mth101" });
  });

  test("checks weak local prerequisites first and skips strong external prerequisites", () => {
    const input = { curriculum, targetConceptId: "base-case", externalPrerequisites: { "base-case": [{ conceptId: "sets", moduleId: "mth101" }] } };
    expect(recommendNextAction({ ...input, mastery: {} })).toMatchObject({ action: "prerequisite_check", concept_id: "call-stack" });
    expect(recommendNextAction({ ...input, mastery: { "call-stack": "DEVELOPING", sets: "DEVELOPING" } })).toMatchObject({ action: "teach", concept_id: "base-case" });
  });

  test.each(["UNKNOWN", "INTRODUCED", "REGRESSED"] as const)("weak prerequisite (%s) triggers prerequisite_check", (s) => {
    expect(rec("base-case", { "call-stack": s })).toMatchObject({ action: "prerequisite_check", concept_id: "call-stack" });
  });

  test("UNKNOWN or INTRODUCED target is taught", () => {
    expect(rec("base-case", { "call-stack": "DEVELOPING" }).action).toBe("teach");
    expect(rec("base-case", { "call-stack": "DEVELOPING", "base-case": "INTRODUCED" }).action).toBe("teach");
  });

  test("DEVELOPING or REGRESSED target is practiced", () => {
    expect(rec("base-case", { "call-stack": "PROFICIENT", "base-case": "DEVELOPING" }).action).toBe("practice");
    expect(rec("base-case", { "call-stack": "PROFICIENT", "base-case": "REGRESSED" }).action).toBe("practice");
  });

  test("PROFICIENT advances to the next ready concept", () => {
    const r = rec("base-case", { "call-stack": "PROFICIENT", "base-case": "PROFICIENT" });
    expect(r).toMatchObject({ action: "advance", concept_id: "recursive-case" });
  });

  test("PROFICIENT with nothing left completes", () => {
    expect(rec("recursive-case", { "base-case": "PROFICIENT", "recursive-case": "PROFICIENT" }).action).toBe("complete");
  });

  test("advance skips concepts whose prerequisites are not yet DEVELOPING", () => {
    const r = rec("functions", { functions: "PROFICIENT", "call-stack": "UNKNOWN" });
    expect(r).toMatchObject({ action: "advance", concept_id: "call-stack" });
    const blocked = recommendNextAction({
      curriculum: { ...curriculum, concepts: curriculum.concepts.filter((c) => c.id === "functions" || c.id === "base-case") },
      targetConceptId: "functions",
      mastery: { functions: "PROFICIENT" },
    });
    expect(blocked.action).toBe("complete");
  });

  test("advance selects the strongest ready priority and can later reach an earlier lower-priority concept", () => {
    const ordered = {
      ...curriculum,
      concepts: curriculum.concepts.map((c) => ({ ...c, prerequisite_concept_ids: [] })),
    };
    const first = recommendNextAction({
      curriculum: ordered,
      targetConceptId: "functions",
      mastery: { functions: "PROFICIENT" },
      priorities: { "call-stack": 0.5, "base-case": 0.2, "recursive-case": 0.9 },
    });
    expect(first).toMatchObject({ action: "advance", concept_id: "recursive-case" });

    const later = recommendNextAction({
      curriculum: ordered,
      targetConceptId: "recursive-case",
      mastery: { functions: "PROFICIENT", "recursive-case": "PROFICIENT" },
      priorities: { "call-stack": 0.5, "base-case": 0.2, "recursive-case": 0.9 },
    });
    expect(later).toMatchObject({ action: "advance", concept_id: "call-stack" });
  });

  test("priority ties preserve curriculum order and cannot preempt reviews or prerequisite checks", () => {
    const ordered = { ...curriculum, concepts: curriculum.concepts.map((c) => ({ ...c, prerequisite_concept_ids: [] })) };
    const priorities = { "call-stack": 1, "base-case": 1, "recursive-case": 1 };
    expect(recommendNextAction({ curriculum: ordered, targetConceptId: "functions", mastery: { functions: "PROFICIENT" }, priorities }))
      .toMatchObject({ action: "advance", concept_id: "call-stack" });
    const linked = { ...curriculum, concepts: curriculum.concepts.map((c) => c.id === "base-case" ? { ...c, prerequisite_concept_ids: ["call-stack"] } : c) };
    expect(recommendNextAction({ curriculum: linked, targetConceptId: "base-case", mastery: {}, priorities }))
      .toMatchObject({ action: "prerequisite_check", concept_id: "call-stack" });
    expect(recommendNextAction({ curriculum: ordered, targetConceptId: "functions", mastery: { functions: "PROFICIENT" }, dueForReview: ["functions"], priorities }))
      .toMatchObject({ action: "review", concept_id: "functions" });
  });

  test("unknown target throws", () => {
    expect(() => rec("ghost", {})).toThrow();
  });

  test("a PROFICIENT concept that is due for review is reviewed before advancing", () => {
    const mastery: Record<string, MasteryState> = { "call-stack": "PROFICIENT", "base-case": "PROFICIENT" };
    expect(recommendNextAction({ curriculum, targetConceptId: "base-case", mastery, dueForReview: ["base-case"] })).toMatchObject({ action: "review", concept_id: "base-case" });
    expect(recommendNextAction({ curriculum, targetConceptId: "base-case", mastery, dueForReview: ["call-stack"] })).toMatchObject({ action: "review", concept_id: "call-stack" });
    expect(recommendNextAction({ curriculum, targetConceptId: "base-case", mastery, dueForReview: [] }).action).toBe("advance");
  });
});

import { explainNextAction } from "./next-action";
import { recursionCurriculum as rc } from "./fixtures/recursion";

describe("explainNextAction", () => {
  const first = rc.concepts[0]?.id ?? "";
  const second = rc.concepts[1]?.id ?? "";
  test("turns policy reasons into prose without ids or state names", () => {
    const text = explainNextAction(rc, { action: "advance", concept_id: second, reason: `${first} is PROFICIENT; ${second} is ready` }, { [first]: "PROFICIENT" });
    expect(text).toContain("is proficient, so");
    expect(text).not.toMatch(/PROFICIENT|[a-z]+-[a-z]+ is/);
    expect(explainNextAction(rc, { action: "teach", concept_id: first, reason: `${first} is UNKNOWN` }, {})).toContain("is new to you");
    expect(explainNextAction(rc, { action: "practice", concept_id: first, reason: `${first} is REGRESSED` }, { [first]: "REGRESSED" })).toContain("slipped");
    expect(explainNextAction(rc, { action: "review", concept_id: first, reason: `${first} is due for review` }, {})).toContain("a short check");
  });
  test("complete only claims the whole course when every concept is proficient or mastered", () => {
    const all = { functions: "PROFICIENT", "call-stack": "MASTERED", "base-case": "PROFICIENT", "recursive-case": "PROFICIENT" } as const;
    const rec = { action: "complete" as const, concept_id: "recursive-case", reason: "recursive-case is PROFICIENT; no further concepts ready" };
    expect(explainNextAction(rc, rec, all)).toBe("Every concept in this course is proficient or mastered for now.");
    // An earlier concept that is still weak.
    const weak = explainNextAction(rc, rec, { ...all, functions: "DEVELOPING" });
    expect(weak).not.toContain("Every concept");
    expect(weak).toContain("Functions");
  });
  test("complete names the blocked later concept and what it needs", () => {
    const cur = {
      ...rc,
      concepts: [
        { ...rc.concepts[0], id: "a", name: "Alpha", prerequisite_concept_ids: [] },
        { ...rc.concepts[0], id: "x", name: "Target", prerequisite_concept_ids: [] },
        { ...rc.concepts[0], id: "y", name: "Later", prerequisite_concept_ids: ["a"] },
      ],
    } as typeof rc;
    const mastery = { a: "REGRESSED", x: "PROFICIENT" } as const;
    const rec = recommendNextAction({ curriculum: cur, targetConceptId: "x", mastery });
    expect(rec.action).toBe("complete");
    const text = explainNextAction(cur, rec, mastery);
    expect(text).toBe("Nothing new is ready yet: Later needs Alpha first.");
  });
  test("review prose follows the concept state", () => {
    const rec = { action: "review" as const, concept_id: first, reason: `${first} is due for review` };
    expect(explainNextAction(rc, rec, { [first]: "MASTERED" })).toContain("was mastered");
    expect(explainNextAction(rc, rec, { [first]: "PROFICIENT" })).toContain("was proficient");
  });
  test("prose reasons pass through", () => {
    expect(explainNextAction(rc, { action: "complete", concept_id: first, reason: "No unseen practice questions are left in this course." }, {})).toBe("No unseen practice questions are left in this course.");
  });
});

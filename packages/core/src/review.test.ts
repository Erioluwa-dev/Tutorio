import { describe, expect, test } from "bun:test";
import type { Curriculum, Question } from "./curriculum";
import { recursionCurriculum as curriculum } from "./fixtures/recursion";
import {
  describeReviewResult,
  isIndependentReviewAnswer,
  MAX_REVIEW_ITEMS,
  planReview,
  REVIEW_HINT_CAP,
  reviewHintAllowed,
  selectReviewQuestion,
} from "./review";

const base = { curriculum, conceptId: "base-case", seenQuestionIds: [] as string[], seenVariantGroups: [] as string[] };

describe("selectReviewQuestion", () => {
  test("never serves a transfer item, even when it is the only unseen one", () => {
    const nonTransferIds = curriculum.questions.filter((q) => q.concept_ids.includes("base-case") && !q.is_transfer).map((q) => q.id);
    expect(curriculum.questions.some((q) => q.concept_ids.includes("base-case") && q.is_transfer)).toBe(true);
    expect(selectReviewQuestion({ ...base, seenQuestionIds: nonTransferIds })).toBeNull();
  });

  test("needs a variant group the student has not seen", () => {
    const first = selectReviewQuestion(base);
    expect(first).not.toBeNull();
    // Same group as a seen question: skipped even though its own id is unseen.
    const sameGroup = selectReviewQuestion({ ...base, seenVariantGroups: [first?.variant_group ?? ""] });
    expect(sameGroup?.variant_group).not.toBe(first?.variant_group);
    const allGroups = curriculum.questions.map((q) => q.variant_group);
    expect(selectReviewQuestion({ ...base, seenVariantGroups: allGroups })).toBeNull();
  });

  test("skips seen ids and retired templates, and is deterministic", () => {
    const first = selectReviewQuestion(base);
    expect(selectReviewQuestion({ ...base, seenQuestionIds: [first?.id ?? ""] })?.id).not.toBe(first?.id);
    expect(selectReviewQuestion(base)).toEqual(selectReviewQuestion(base));
    const tagged: Curriculum = { ...curriculum, questions: curriculum.questions.map((q): Question => ({ ...q, template_id: "tpl-bad" })) };
    expect(selectReviewQuestion({ ...base, curriculum: tagged, excludedTemplateIds: ["tpl-bad"] })).toBeNull();
  });

  test("a retired question id is never the review question", () => {
    const first = selectReviewQuestion(base);
    const next = selectReviewQuestion({ ...base, excludedTemplateIds: [first?.id ?? ""] });
    expect(next?.id).not.toBe(first?.id);
    const everyId = curriculum.questions.map((q) => q.id);
    expect(selectReviewQuestion({ ...base, excludedTemplateIds: everyId })).toBeNull();
    expect(planReview({ curriculum, due: ["base-case"], seenQuestionIds: [], seenVariantGroups: [], excludedTemplateIds: everyId })).toEqual([]);
  });

  test("only questions for the concept are considered", () => {
    expect(selectReviewQuestion({ ...base, conceptId: "no-such-concept" })).toBeNull();
    expect(selectReviewQuestion(base)?.concept_ids).toContain("base-case");
  });
});

describe("planReview", () => {
  const ids = curriculum.concepts.map((c) => c.id);

  test("keeps curriculum order, whatever order the due list arrives in", () => {
    const due = [...ids].reverse();
    const plan = planReview({ curriculum, due, seenQuestionIds: [], seenVariantGroups: [] });
    expect(plan).toEqual(ids.filter((id) => plan.includes(id)));
  });

  test("drops concepts with nothing fresh to ask and ignores concepts that are not due", () => {
    const exhausted = curriculum.questions.filter((q) => q.concept_ids.includes(ids[0] ?? "")).map((q) => q.variant_group);
    const plan = planReview({ curriculum, due: ids, seenQuestionIds: [], seenVariantGroups: exhausted });
    expect(plan).not.toContain(ids[0]);
    expect(planReview({ curriculum, due: [], seenQuestionIds: [], seenVariantGroups: [] })).toEqual([]);
  });

  test("is capped", () => {
    expect(planReview({ curriculum, due: ids, seenQuestionIds: [], seenVariantGroups: [], limit: 1 })).toHaveLength(1);
    expect(MAX_REVIEW_ITEMS).toBeGreaterThanOrEqual(3);
  });
});

describe("hint cap", () => {
  test("only the nudge is offered, so any review answer stays independent", () => {
    expect(REVIEW_HINT_CAP).toBe(1);
    expect(reviewHintAllowed(1)).toBe(true);
    expect(reviewHintAllowed(2)).toBe(false);
    expect(reviewHintAllowed(5)).toBe(false);
    expect(isIndependentReviewAnswer(0)).toBe(true);
    expect(isIndependentReviewAnswer(1)).toBe(true);
    expect(isIndependentReviewAnswer(2)).toBe(false);
  });
});

describe("describeReviewResult", () => {
  const now = "2026-01-10T00:00:00.000Z";
  const base = { before: "PROFICIENT", after: "PROFICIENT", outcome: "correct", maxHintLevel: 0, nextReviewAt: null, now } as const;

  test("first independent pass is MASTERED", () => {
    expect(describeReviewResult({ ...base, after: "MASTERED" }).verdict).toBe("mastered");
  });

  test("a pass of an already mastered concept names when it is next due", () => {
    const r = describeReviewResult({ ...base, before: "MASTERED", after: "MASTERED", nextReviewAt: "2026-01-31T00:00:00.000Z" });
    expect(r.verdict).toBe("passed");
    expect(r.detail).toContain("in about 21 days");
  });

  test("a miss is evidence, not a demotion", () => {
    const r = describeReviewResult({ ...base, outcome: "incorrect" });
    expect(r.verdict).toBe("missed");
    expect(r.detail).toContain("One miss does not lower your level");
  });

  test("two misses in a row regress and say so", () => {
    expect(describeReviewResult({ ...base, outcome: "incorrect", after: "REGRESSED" }).verdict).toBe("regressed");
  });

  test("a correct answer with a bigger hint is not a pass", () => {
    expect(describeReviewResult({ ...base, maxHintLevel: 2 }).verdict).toBe("missed");
  });

  test("an ungradable answer changes nothing", () => {
    expect(describeReviewResult({ ...base, outcome: "insufficient_evidence" }).verdict).toBe("not_counted");
  });
});

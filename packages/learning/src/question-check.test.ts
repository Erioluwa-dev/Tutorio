import { describe, expect, test } from "bun:test";
import type { Question } from "@tutorio/core";
import { questionCheck, CHECK_TEXT } from "./question-check";
import { toQuestionView } from "./view";

function q(over: Partial<Question>): Question {
  return {
    id: "q1",
    concept_ids: ["c1"],
    variant_group: "g1",
    difficulty: 2,
    answer_type: "exact_value",
    prompt: "What is 6 times 7?",
    expected_answer: "42",
    is_transfer: false,
    source: "generated",
    ...over,
  };
}

describe("questionCheck (P-002)", () => {
  test("a recorded key status wins over the verification tier", () => {
    expect(questionCheck(q({ key_status: "disputed", verification_tier: "computed" })).status).toBe("disputed");
  });

  test("computed tier is verified and says the answer was recomputed", () => {
    const c = questionCheck(q({ verification_tier: "computed" }));
    expect(c.status).toBe("verified");
    expect(c.checks).toContain(CHECK_TEXT.computed);
    expect(c.checks).toContain(CHECK_TEXT.structural);
  });

  test("model_agreed and grounded tiers are verified with their own check", () => {
    expect(questionCheck(q({ verification_tier: "model_agreed" })).checks).toContain(CHECK_TEXT.model_agreed);
    const g = questionCheck(q({ verification_tier: "grounded" }));
    expect(g.status).toBe("verified");
    expect(g.checks).toContain(CHECK_TEXT.grounded);
  });

  test("a generated key with no passing tier is proposed", () => {
    expect(questionCheck(q({ verification_tier: "unverified" })).status).toBe("proposed");
    expect(questionCheck(q({})).status).toBe("proposed");
  });

  test("no key at all is unkeyed", () => {
    expect(questionCheck(q({ expected_answer: undefined, answer_type: "free_text" })).status).toBe("unkeyed");
  });

  test("a rubric adds the mark scheme check", () => {
    const rubric = { model_answer: "x", must_include: [], common_mistakes: [], max_score: 1 } as unknown as Question["rubric"];
    expect(questionCheck(q({ answer_type: "free_text", expected_answer: undefined, rubric, verification_tier: "grounded" })).checks).toContain(
      CHECK_TEXT.mark_scheme,
    );
  });

  test("authored questions are not run through the generated-question structural rules", () => {
    const c = questionCheck(q({ source: "authored" }));
    expect(c.checks).not.toContain(CHECK_TEXT.structural);
    expect(c.checks).toContain(CHECK_TEXT.authored);
    expect(c.status).toBe("verified");
  });

  test("the check never carries the answer", () => {
    const view = toQuestionView(q({ verification_tier: "computed", expected_answer: "4242" }), []);
    expect(view.check.status).toBe("verified");
    expect(JSON.stringify(view)).not.toContain("4242");
  });
});

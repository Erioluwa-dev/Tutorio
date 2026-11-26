import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { REVIEW_REDACTION, type KeyReviewItem } from "@tutorio/db";
import { KeyReviewDetail } from "./detail";

const base: KeyReviewItem = {
  questionId: "q1", module: { institution: "UNILAG", code: "MTH101" }, number: "1", year: 2026,
  status: "disputed", lastHumanDecisionAt: null, prompt: "Find the sum.", stem: null, options: null,
  answerType: "exact_value", keyClass: "closed", expectedAnswer: null, currentMarking: null, rubric: null,
  rule: "report.open", marks: null, pinnedShared: false, canPin: false, evidence: [], reports: [],
};

test("displays a redacted key and leaves its Verify fields empty", () => {
  const redacted = `Conflicting source ${REVIEW_REDACTION}`;
  const answer = renderToStaticMarkup(<KeyReviewDetail item={{ ...base, expectedAnswer: redacted }} admin={false} />);
  expect(answer).toContain(redacted);
  expect(answer).toMatch(/<textarea id="verified-answer"[^>]*><\/textarea>/);

  const marking = renderToStaticMarkup(<KeyReviewDetail admin={false} item={{
    ...base, keyClass: "open", answerType: "free_text", currentMarking: {
      partial_min: 1,
      points: [
        { id: "p1", description: redacted, marks: 1 },
        { id: "p2", description: "Explain the derivation.", marks: 1 },
      ],
    },
  }} />);
  expect(marking).toContain(redacted);
  expect(marking).toMatch(/<input id="mark-description-0"[^>]*value=""/);
  expect(marking).toMatch(/<input id="mark-description-1"[^>]*value="Explain the derivation\."/);
});

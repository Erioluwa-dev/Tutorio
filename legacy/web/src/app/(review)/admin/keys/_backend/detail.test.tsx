import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { REVIEW_REDACTION, type KeyQueueItem, type KeyReviewItem } from "@tutorio/db";
import { KeyReviewDetail } from "./detail";

const base: KeyReviewItem = {
  questionId: "q1", module: { institution: "UNILAG", code: "MTH101" }, number: "1", year: 2026,
  status: "disputed", lastHumanDecisionAt: null, prompt: "Find the sum.", stem: null, options: null,
  answerType: "exact_value", keyClass: "closed", expectedAnswer: null, currentMarking: null, rubric: null,
  rule: "report.open", marks: null, pinnedShared: false, canPin: false, evidence: [], reports: [],
};

const queueItems: KeyQueueItem[] = [{
  questionId: "q1", module: { institution: "UNILAG", code: "MTH101" }, number: "1", year: 2026,
  status: "disputed", preview: "Find the sum.", studentsAffected: 3, lastEvidenceAt: new Date("2026-11-20T10:00:00Z"),
}];
const detail = (item: KeyReviewItem, admin = false) => <KeyReviewDetail item={item} queueItems={queueItems} page={1} hasNext={false} admin={admin} />;

test("displays a redacted key and leaves its Verify fields empty", () => {
  const redacted = `Conflicting source ${REVIEW_REDACTION}`;
  const answer = renderToStaticMarkup(detail({ ...base, expectedAnswer: redacted }));
  expect(answer).toContain(redacted);
  expect(answer).toMatch(/<textarea id="verified-answer"[^>]*><\/textarea>/);

  const marking = renderToStaticMarkup(detail({
    ...base, keyClass: "open", answerType: "free_text", currentMarking: {
      partial_min: 1,
      points: [
        { id: "p1", description: redacted, marks: 1 },
        { id: "p2", description: "Explain the derivation.", marks: 1 },
      ],
    },
  }));
  expect(marking).toContain(redacted);
  expect(marking).toMatch(/<input id="mark-description-0"[^>]*value=""/);
  expect(marking).toMatch(/<input id="mark-description-1"[^>]*value="Explain the derivation\."/);
});

test("keeps the scoped active queue beside detail and leaves admin overrides to admins", () => {
  const teacherHtml = renderToStaticMarkup(detail(base));
  expect(teacherHtml).not.toMatch(/<main\b/);
  expect(teacherHtml).toContain('aria-label="Answer key review queue"');
  expect(teacherHtml).toContain('aria-current="true"');
  expect(teacherHtml).toContain("3 students affected");
  expect(teacherHtml).toContain("When a key changes, Tutorio rechecks past attempts and notifies affected students.");
  expect(teacherHtml).not.toContain("Clear human decisions");
  expect(teacherHtml).not.toContain(">Retire</button>");

  const adminHtml = renderToStaticMarkup(detail(base, true));
  expect(adminHtml).toContain("Clear human decisions");
  expect(adminHtml).toContain(">Retire</button>");
});

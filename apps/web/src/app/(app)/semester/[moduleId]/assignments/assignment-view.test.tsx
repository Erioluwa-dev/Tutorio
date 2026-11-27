import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { AssignmentView } from "./assignment-view";

const assignment = {
  id: "assignment-1",
  userId: "student-1",
  moduleId: "module-1",
  uploadId: "upload-1",
  title: "Assignment 2",
  dueAt: new Date("2026-12-04T00:00:00Z"),
  mode: "guided" as const,
  modeLockedBy: null,
  status: "review" as const,
  createdAt: new Date("2026-11-28T00:00:00Z"),
  updatedAt: new Date("2026-11-28T00:00:00Z"),
};

describe("assignment screen", () => {
  test("shows imported draft questions and an explicit confirmation before practice", () => {
    const html = renderToStaticMarkup(<AssignmentView
      moduleId="module-1"
      assignment={assignment}
      drafts={[{ questionId: "question-1", prompt: "Swap two integers using pointers.", options: null }]}
      items={[]}
      views={[]}
    />);

    expect(html).toContain("Assignment 2");
    expect(html).toContain("Swap two integers using pointers.");
    expect(html).toContain("Review these private questions before you start.");
    expect(html).toContain("Confirm assignment");
    expect(html).not.toContain("Submit answer");
  });

  test("shows the saved Help mode and accurate assisted-mastery explanation", () => {
    const html = renderToStaticMarkup(<AssignmentView
      moduleId="module-1"
      assignment={{ ...assignment, status: "ready", mode: "help" }}
      drafts={[]}
      items={[{ id: "item-1", assignmentId: "assignment-1", position: 0, questionId: "question-1", hintsUsed: 0, helpViewedAt: new Date("2026-11-28T00:00:00Z"), workedSolution: { steps: ["Keep a copy before overwriting."], finalAnswer: "swap(&x, &y)", verified: true, keyVersion: 1, keyStatus: "verified" }, lastAttemptId: null, createdAt: new Date("2026-11-28T00:00:00Z"), keyVersion: 1 }]}
      views={[{ ok: true, value: { questionId: "question-1", moduleId: "module-1", paperLabel: null, year: null, number: "1", stem: null, prompt: "Swap two integers using pointers.", itemType: "code", answerType: "code", options: null, marks: null, keyStatus: "verified", use: "graded", notices: [], needsDiagram: false, diagramNote: null, fileUploadId: null, conceptId: "pointers", codeLanguage: "c", attempted: false } }]}
    />);

    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain("Help");
    expect(html).toContain("recorded as assisted");
    expect(html).toContain("raise your mastery");
    expect(html).toContain("Worked solution");
    expect(html).toContain("Keep a copy before overwriting.");
    expect(html).toContain("Try a similar question alone");
  });

  test("keeps Guided hints, working checks and draft feedback for an untouched question", () => {
    const html = renderToStaticMarkup(<AssignmentView
      moduleId="module-1"
      assignment={{ ...assignment, status: "ready", mode: "guided" }}
      drafts={[]}
      items={[{ id: "item-1", assignmentId: "assignment-1", position: 0, questionId: "question-1", hintsUsed: 0, helpViewedAt: null, workedSolution: null, lastAttemptId: null, createdAt: new Date("2026-11-28T00:00:00Z"), keyVersion: 1 }]}
      views={[{ ok: true, value: { questionId: "question-1", moduleId: "module-1", paperLabel: null, year: null, number: "1", stem: null, prompt: "Swap two integers using pointers.", itemType: "code", answerType: "code", options: null, marks: null, keyStatus: "verified", use: "graded", notices: [], needsDiagram: false, diagramNote: null, fileUploadId: null, conceptId: "pointers", codeLanguage: "c", attempted: false } }]}
    />);

    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain("Get a hint");
    expect(html).toContain("Run working check");
    expect(html).toContain("Get draft feedback");
    expect(html).not.toContain("Show worked solution");
  });
});

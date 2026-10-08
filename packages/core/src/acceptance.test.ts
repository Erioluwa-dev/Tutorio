import { expect, test } from "bun:test";
import { validateCurriculum } from "./curriculum";
import { recursionCurriculum as curriculum } from "./fixtures/recursion";
import { gradeDeterministic } from "./grading";
import { computeMastery, type MasteryAttempt, type MasteryState } from "./mastery";
import { recommendNextAction } from "./next-action";
import { selectDiagnostic, selectQuestion } from "./selection";
import { createSession, transition, type SessionEvent, type SessionState } from "./session";

const CONCEPT = "base-case";

function step(s: SessionState, e: SessionEvent): SessionState {
  const r = transition(s, e);
  if (!r.ok) throw new Error(r.error);
  return r.state;
}

test("PRD flow for 'base case' reaches PROFICIENT with auditable evidence", () => {
  expect(validateCurriculum(curriculum)).toEqual([]);

  let session = step(createSession(CONCEPT), { type: "start_diagnostic" });
  const diagnostic = selectDiagnostic({ curriculum, conceptId: CONCEPT });
  expect(diagnostic.length).toBeGreaterThanOrEqual(3);
  const seenQuestionIds = diagnostic.map((q) => q.id);
  const seenVariantGroups = diagnostic.map((q) => q.variant_group);
  session = step(session, { type: "diagnostic_complete" });
  session = step(session, { type: "teaching_done" });

  const attempts: MasteryAttempt[] = [];
  let mastery: MasteryState = "UNKNOWN";
  const mark = (id: string, group: string): void => {
    seenQuestionIds.push(id);
    seenVariantGroups.push(group);
  };
  const attempt = (purpose: "practice" | "retry" | "transfer", response: string, id: string): "correct" | "incorrect" => {
    const q = selectQuestion({ curriculum, conceptId: CONCEPT, purpose, seenQuestionIds, seenVariantGroups });
    if (!q) throw new Error("no question");
    mark(q.id, q.variant_group);
    const grade = gradeDeterministic(q, response);
    if (grade.kind !== "graded") throw new Error("expected deterministic grade");
    attempts.push({ id, outcome: grade.outcome, max_hint_level: 0, variant_group: q.variant_group, is_transfer: q.is_transfer, created_at: `2026-01-01T00:00:0${String(attempts.length)}Z` });
    return grade.outcome;
  };
  const update = (taught: boolean) => {
    const r = computeMastery({ concept_id: CONCEPT, current_state: mastery, taught, attempts });
    mastery = r.state;
    return r;
  };

  expect(update(true).state).toBe("INTRODUCED");

  expect(attempt("practice", "wrong", "att-1")).toBe("incorrect");
  session = step(session, { type: "answer_submitted", outcome: "incorrect" });
  session = step(session, { type: "feedback_acknowledged" });
  expect(session.status).toBe("RETEACH");
  session = step(session, { type: "reteach_done" });
  expect(update(true).event).toBeNull();

  expect(attempt("retry", "0", "att-2")).toBe("correct");
  session = step(session, { type: "answer_submitted", outcome: "correct" });
  session = step(session, { type: "feedback_acknowledged" });
  expect(session.status).toBe("TRANSFER");
  expect(update(true).state).toBe("DEVELOPING");

  expect(attempt("transfer", "NULL", "att-3")).toBe("correct");
  session = step(session, { type: "answer_submitted", outcome: "correct" });
  session = step(session, { type: "feedback_acknowledged" });
  expect(session.status).toBe("MASTERY_UPDATE");

  const final = update(true);
  expect(final.state).toBe("PROFICIENT");
  expect(final.event).toEqual({
    from_state: "DEVELOPING",
    to_state: "PROFICIENT",
    rule: "proficient.two_independent_with_transfer",
    evidence_attempt_ids: ["att-2", "att-3"],
  });
  session = step(session, { type: "mastery_updated" });
  expect(session.status).toBe("NEXT_ACTION");

  const next = recommendNextAction({ curriculum, targetConceptId: CONCEPT, mastery: { "call-stack": "DEVELOPING", [CONCEPT]: mastery } });
  expect(next).toMatchObject({ action: "advance", concept_id: "recursive-case" });
});

import { describe, expect, test } from "bun:test";
import { createSession, transition, type GradedOutcome, type SessionEvent, type SessionState, type SessionStatus } from "./session";

function apply(s: SessionState, ...events: SessionEvent[]): SessionState {
  return events.reduce((acc, e) => {
    const r = transition(acc, e);
    if (!r.ok) throw new Error(r.error);
    return r.state;
  }, s);
}
const toPractice = (): SessionState =>
  apply(createSession("c"), { type: "start_diagnostic" }, { type: "diagnostic_complete" }, { type: "teaching_done" });
const answer = (outcome: GradedOutcome): SessionEvent => ({ type: "answer_submitted", outcome });
const ack: SessionEvent = { type: "feedback_acknowledged" };

describe("session transitions", () => {
  test("happy path to completion", () => {
    let s = toPractice();
    expect(s.status).toBe("PRACTICE");
    s = apply(s, answer("correct"), ack);
    expect(s.status).toBe("TRANSFER");
    s = apply(s, answer("correct"), ack);
    expect(s.status).toBe("MASTERY_UPDATE");
    s = apply(s, { type: "mastery_updated" });
    expect(s.status).toBe("NEXT_ACTION");
    expect(apply(s, { type: "next_action_chosen", action: "complete" }).status).toBe("COMPLETED");
    expect(apply(s, { type: "next_action_chosen", action: "teach", concept_id: "d" })).toMatchObject({ status: "TEACHING", concept_id: "d" });
    expect(apply(s, { type: "next_action_chosen", action: "practice", concept_id: "c" }).status).toBe("PRACTICE");
  });

  test("incorrect or partial routes through RETEACH back to PRACTICE", () => {
    for (const o of ["incorrect", "partially_correct"] as const) {
      const s = apply(toPractice(), answer(o), ack);
      expect(s.status).toBe("RETEACH");
      expect(apply(s, { type: "reteach_done" }).status).toBe("PRACTICE");
    }
  });

  test("two consecutive incorrect routes to PREREQUISITE_CHECK then TEACHING", () => {
    let s = apply(toPractice(), answer("incorrect"), ack, { type: "reteach_done" }, answer("incorrect"), ack);
    expect(s.status).toBe("PREREQUISITE_CHECK");
    s = apply(s, { type: "prerequisite_check_done", concept_id: "prereq" });
    expect(s).toMatchObject({ status: "TEACHING", concept_id: "prereq", consecutive_incorrect: 0 });
  });

  test("a correct answer resets the streak; partial leaves it", () => {
    let s = apply(toPractice(), answer("incorrect"), ack, { type: "reteach_done" }, answer("partially_correct"), ack, { type: "reteach_done" });
    expect(s.consecutive_incorrect).toBe(1);
    s = apply(s, answer("correct"));
    expect(s.consecutive_incorrect).toBe(0);
  });

  test("illegal transitions are rejected", () => {
    const created = createSession("c");
    expect(transition(created, { type: "teaching_done" }).ok).toBe(false);
    expect(transition(created, answer("correct")).ok).toBe(false);
    expect(transition(toPractice(), { type: "mastery_updated" }).ok).toBe(false);
    expect(transition(toPractice(), ack).ok).toBe(false);
    const done = apply(toPractice(), answer("correct"), ack, answer("correct"), ack, { type: "mastery_updated" }, { type: "next_action_chosen", action: "complete" });
    expect(transition(done, { type: "pause" }).ok).toBe(false);
    expect(transition(done, { type: "resume" }).ok).toBe(false);
    expect(transition(created, { type: "resume" }).ok).toBe(false);
  });

  test("pause from any non-terminal state resumes to the same state", () => {
    const setups: [SessionStatus, SessionState][] = [
      ["CREATED", createSession("c")],
      ["DIAGNOSTIC", apply(createSession("c"), { type: "start_diagnostic" })],
      ["PRACTICE", toPractice()],
      ["FEEDBACK", apply(toPractice(), answer("correct"))],
      ["RETEACH", apply(toPractice(), answer("incorrect"), ack)],
      ["TRANSFER", apply(toPractice(), answer("correct"), ack)],
    ];
    for (const [status, s] of setups) {
      expect(s.status).toBe(status);
      const paused = apply(s, { type: "pause" });
      expect(paused).toMatchObject({ status: "PAUSED", paused_from: status });
      expect(transition(paused, { type: "pause" }).ok).toBe(false);
      expect(apply(paused, { type: "resume" })).toEqual(s);
    }
  });
});

describe("review sessions (G-013)", () => {
  const review = (): SessionState => apply(createSession("c", "review"), { type: "start_review" });

  test("go straight to a question, with no diagnostic", () => {
    expect(review().status).toBe("PRACTICE");
    expect(transition(createSession("c", "review"), { type: "start_diagnostic" }).ok).toBe(false);
    expect(transition(createSession("c"), { type: "start_review" }).ok).toBe(false);
  });

  test("feedback leads to the next due concept or to the summary, never to reteach, retry or transfer", () => {
    for (const outcome of ["correct", "partially_correct", "incorrect"] as const) {
      const answered = apply(review(), answer(outcome));
      expect(answered.status).toBe("FEEDBACK");
      expect(apply(answered, { type: "review_next", concept_id: "d" })).toMatchObject({ status: "PRACTICE", concept_id: "d", feedback: null });
      expect(apply(answered, ack).status).toBe("MASTERY_UPDATE");
    }
  });

  test("a miss never builds the failure streak into a prerequisite check", () => {
    let s = review();
    for (const id of ["a", "b", "c"]) s = apply(s, answer("incorrect"), { type: "review_next", concept_id: id });
    expect(s.consecutive_incorrect).toBe(0);
  });

  test("the session can only end, not branch into teaching", () => {
    const done = apply(review(), answer("correct"), ack, { type: "mastery_updated" });
    expect(done.status).toBe("NEXT_ACTION");
    expect(transition(done, { type: "next_action_chosen", action: "teach", concept_id: "d" }).ok).toBe(false);
    expect(transition(done, { type: "next_action_chosen", action: "practice", concept_id: "d" }).ok).toBe(false);
    expect(apply(done, { type: "next_action_chosen", action: "complete" }).status).toBe("COMPLETED");
  });

  test("review_next is illegal in an ordinary session, and the mode survives pause and resume", () => {
    expect(transition(apply(toPractice(), answer("correct")), { type: "review_next", concept_id: "d" }).ok).toBe(false);
    expect(apply(review(), { type: "pause" }, { type: "resume" }).mode).toBe("review");
  });
});

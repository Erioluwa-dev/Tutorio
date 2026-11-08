import { describe, expect, test } from "bun:test";
import { FLAG_RULES, flagQuestions, type FlagAttempt } from "./question-flags";

const a = (userId: string, questionId: string, outcome: FlagAttempt["outcome"], p: Partial<FlagAttempt> = {}): FlagAttempt => ({
  userId,
  questionId,
  conceptId: "c1",
  outcome,
  maxHintLevel: 0,
  dontKnow: false,
  ...p,
});

/** `n` students who answer the concept's other questions well (so they count as strong), with `outcomeOnQ` on "q". */
function cohort(n: number, outcomeOnQ: (i: number) => FlagAttempt["outcome"], question = "q"): FlagAttempt[] {
  const out: FlagAttempt[] = [];
  for (let i = 0; i < n; i++) {
    const u = `u${String(i)}`;
    for (const other of ["o1", "o2", "o3"]) out.push(a(u, other, "correct"));
    out.push(a(u, question, outcomeOnQ(i)));
  }
  return out;
}

describe("flagQuestions", () => {
  test("flags a question that strong students fail far more than the concept's others", () => {
    const flags = flagQuestions(cohort(10, (i) => (i < 7 ? "incorrect" : "correct")));
    expect(flags).toHaveLength(1);
    expect(flags[0]).toMatchObject({ questionId: "q", reason: "strong_students_failing", strongAttempts: 10, students: 10 });
    expect(flags[0]?.strongFailRate).toBeCloseTo(0.7);
    expect(flags[0]?.baselineFailRate).toBe(0);
    expect(flags[0]?.detail).toContain("70%");
  });

  test("a question strong students pass is left alone", () => {
    expect(flagQuestions(cohort(10, () => "correct"))).toEqual([]);
  });

  test("a hard question is not flagged when students are equally weak elsewhere", () => {
    // Nobody here is strong: they miss the other questions too.
    const all: FlagAttempt[] = [];
    for (let i = 0; i < 10; i++) for (const q of ["o1", "o2", "o3", "q"]) all.push(a(`u${String(i)}`, q, i % 2 === 0 ? "correct" : "incorrect"));
    expect(flagQuestions(all).filter((f) => f.reason === "strong_students_failing")).toEqual([]);
  });

  test("too little data is never judged", () => {
    expect(flagQuestions(cohort(FLAG_RULES.minStudents - 1, () => "incorrect"))).toEqual([]);
    // Many attempts by too few students.
    const few = [...cohort(2, () => "incorrect"), ...cohort(2, () => "incorrect"), ...cohort(2, () => "incorrect"), ...cohort(2, () => "incorrect")];
    expect(flagQuestions(few)).toEqual([]);
  });

  test("a student cannot be strong on the strength of the question itself", () => {
    // Each student has only the one question in the concept besides two others: not enough "others" to count as strong.
    const all: FlagAttempt[] = [];
    for (let i = 0; i < 10; i++) {
      all.push(a(`u${String(i)}`, "o1", "correct"), a(`u${String(i)}`, "o2", "correct"), a(`u${String(i)}`, "q", "incorrect"));
    }
    expect(flagQuestions(all).map((f) => f.reason)).toEqual(["nobody_passes"]);
  });

  test("nobody_passes fires on its own when no one is strong", () => {
    const all = Array.from({ length: 8 }, (_, i) => a(`u${String(i)}`, "q", "incorrect"));
    expect(flagQuestions(all)).toMatchObject([{ questionId: "q", reason: "nobody_passes", students: 8, attempts: 8 }]);
  });

  test("I don't know and ungradable answers are not evidence about the question", () => {
    const all = Array.from({ length: 8 }, (_, i) =>
      i % 2 === 0 ? a(`u${String(i)}`, "q", "incorrect", { dontKnow: true }) : a(`u${String(i)}`, "q", "insufficient_evidence"),
    );
    expect(flagQuestions(all)).toEqual([]);
  });

  test("a partly correct answer counts as passing for nobody_passes", () => {
    const all = Array.from({ length: 8 }, (_, i) => a(`u${String(i)}`, "q", i === 0 ? "partially_correct" : "incorrect"));
    expect(flagQuestions(all)).toEqual([]);
  });

  test("output is ordered by question id and deterministic", () => {
    const all = [...cohort(10, () => "incorrect", "zz"), ...cohort(10, () => "incorrect", "aa")];
    const ids = flagQuestions(all).map((f) => f.questionId);
    expect(ids).toEqual([...ids].sort());
    expect(flagQuestions(all)).toEqual(flagQuestions(all));
  });
});

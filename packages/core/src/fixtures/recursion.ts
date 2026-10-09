// TEST FIXTURE ONLY: small recursion curriculum for unit and acceptance tests.
// Not reviewed production content; never seed it into a real database.
import type { Curriculum, Question } from "../curriculum";

const CID = "cur-recursion";

type Extra = Partial<Pick<Question, "is_transfer" | "options" | "rubric" | "answer_type">>;

function q(id: string, concept: string, group: string, difficulty: number, prompt: string, expected: string, extra: Extra = {}): Question {
  return {
    id,
    concept_ids: [concept],
    variant_group: group,
    difficulty,
    answer_type: extra.answer_type ?? "exact_value",
    prompt,
    is_transfer: extra.is_transfer ?? false,
    source: "authored",
    ...(expected !== "" ? { expected_answer: expected } : {}),
    ...(extra.options ? { options: extra.options } : {}),
    ...(extra.rubric ? { rubric: extra.rubric } : {}),
  };
}

const mc = (...ids: string[]): { id: string; text: string }[] => ids.map((id) => ({ id, text: `Option ${id}` }));

export const recursionCurriculum: Curriculum = {
  id: CID,
  slug: "recursion",
  title: "Recursion (test fixture)",
  version: "0",
  status: "draft",
  concepts: [
    { id: "functions", curriculum_id: CID, name: "Functions", description: "Calling and returning.", prerequisite_concept_ids: [], difficulty: 1 },
    { id: "call-stack", curriculum_id: CID, name: "Call stack", description: "How calls nest.", prerequisite_concept_ids: ["functions"], difficulty: 2 },
    { id: "base-case", curriculum_id: CID, name: "Base case", description: "When recursion stops.", prerequisite_concept_ids: ["call-stack"], difficulty: 3 },
    { id: "recursive-case", curriculum_id: CID, name: "Recursive case", description: "Reducing to a smaller problem.", prerequisite_concept_ids: ["base-case"], difficulty: 4 },
  ],
  questions: [
    q("fn-1", "functions", "fn-a", 1, "What does f(2) return if f(x) = x + 1?", "3"),
    q("fn-2", "functions", "fn-b", 1, "Which keyword hands a value back to the caller?", "return"),
    q("fn-t", "functions", "fn-t", 2, "g(x) = f(f(x)) with f(x) = x * 2. What is g(3)?", "12", { is_transfer: true }),
    q("cs-1", "call-stack", "cs-a", 1, "How many frames exist when f calls g calls h?", "3"),
    q("cs-2", "call-stack", "cs-b", 2, "Which frame is removed first?", "a", { answer_type: "multiple_choice", options: mc("a", "b") }),
    q("cs-t", "call-stack", "cs-t", 3, "A function calls itself 4 times then stops. Peak frames?", "5", { is_transfer: true }),
    q("bc-1", "base-case", "bc-a", 1, "Which input stops fact(n) = n * fact(n-1)?", "0"),
    q("bc-2", "base-case", "bc-b", 1, "What happens with no base case?", "a", { answer_type: "multiple_choice", options: mc("a", "b", "c") }),
    q("bc-3", "base-case", "bc-c", 2, "fib(1) returns 1; what is the base case value for fib(0)?", "0"),
    q("bc-4", "base-case", "bc-d", 2, "sum(n) stops at n = 0 returning 0. What is sum(0)?", "0"),
    q("bc-t", "base-case", "bc-t", 3, "Walking a linked list recursively: what is the base case node?", "null", { is_transfer: true }),
    q("rc-1", "recursive-case", "rc-a", 2, "fact(n) = n * fact(?)", "n-1"),
    q("rc-2", "recursive-case", "rc-b", 3, "sum(3) = 3 + sum(?)", "2"),
    q("rc-t", "recursive-case", "rc-t", 4, "Explain how reversing a string reduces to a smaller problem.", "", {
      is_transfer: true,
      answer_type: "free_text",
      rubric: {
        profile: "explain_concept",
        must_include: [
          { id: "rest", description: "Reverses the rest of the string and appends the first character." },
          { id: "shrinks", description: "Each call works on a shorter string." },
        ],
        common_mistakes: [{ id: "no-progress", description: "Says the function calls itself without saying how the input shrinks." }],
        no_credit: ["It calls itself."],
        partial_min: 1,
      },
    }),
  ],
  misconceptions: [
    { id: "mis-no-base", concept_id: "base-case", description: "Believes recursion stops by itself.", indicators: ["it just stops", "runs once"] },
    { id: "mis-shared-frame", concept_id: "call-stack", description: "Thinks each call reuses one frame.", indicators: ["same variable", "one frame"] },
  ],
};

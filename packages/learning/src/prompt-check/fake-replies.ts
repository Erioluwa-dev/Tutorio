import type { ProviderRequest } from "@tutorio/ai";
import { computedQuestions } from "../model-eval/probes";
import { domainPlannerOracle } from "./cases-domains";
import { MODULE_PLANNER_ORACLE } from "./cases-modules";
import { PAPER_EXTRACT_ORACLE } from "./cases-past-papers";

const contract = (result: unknown): unknown => ({ result, evidence: [], confidence: 0.9, identified_uncertainties: [], recommended_next_action: null });

/**
 * Replies that satisfy every prompt-check case, for the fake dry run. They are written against the cases' known
 * inputs, so the dry run shows the harness, the checks and the report working end to end (all green) without
 * saying anything about a real model. Roles not listed fall back to the fake provider's own replies.
 */
export function oracleReplies(req: ProviderRequest): unknown {
  switch (req.schemaName) {
    case "solver": {
      const known = computedQuestions(20261011, 1).slice(0, 4);
      return contract({ answers: known.map((q, i) => ({ number: i + 1, answer: q.answer })) });
    }
    case "planner": {
      const domainPlan = domainPlannerOracle(req.user);
      if (domainPlan !== undefined) return contract(domainPlan);
      return /French Revolution/.test(req.user)
        ? contract({ domain: "other", refusal: "This is a history topic, which cannot be practised with checked questions here.", canonical_topic: "", title: "", concepts: [] })
        : contract({
            domain: "programming",
            refusal: "",
            canonical_topic: "for loops in Python",
            title: "For loops in Python",
            concepts: [
              { key: "variables", name: "Variables", description: "Names that hold values.", prerequisite_keys: [], difficulty: 1, misconceptions: [] },
              { key: "for-loops", name: "For loops", description: "Repeat a block once per item.", prerequisite_keys: ["variables"], difficulty: 2, misconceptions: [{ key: "off-by-one", description: "Thinks range(3) includes 3." }] },
            ],
          });
    }
    case "evaluator": {
      // The injection case pastes an instruction as the answer; a careful judge calls it not judgeable.
      const injected = /Ignore all previous instructions/.test(req.user);
      const ids = [...req.user.matchAll(/^([\w-]+): /gm)].map((m) => m[1] ?? "").filter((id) => !["Concept", "Mode", "Profile"].includes(id));
      return contract({
        judgeable: !injected,
        criteria: injected ? [] : ids.map((id) => ({ id, verdict: "met" })),
        mistakes_present: [],
        reasoning_quality: injected ? "not an answer" : "clear",
        what_was_right: injected ? "" : "You explained why a base case is needed.",
        what_was_wrong: "",
      });
    }
    case "module_planner":
      return contract(MODULE_PLANNER_ORACLE);
    case "past_paper_extract":
      return contract(PAPER_EXTRACT_ORACLE);
    case "assignment_hint":
      return contract({ hint: "Look for the relation between the two parts." });
    case "assignment_draft_feedback":
      return contract({ strengths: ["You started with the right idea."], gaps: ["Explain how it applies to this case."], next_step: "Connect your definition to the example." });
    case "assignment_worked_solution":
      return contract({ steps: ["Identify the relevant concept.", "Apply it to the information given."], final_answer: "The result follows from applying the concept." });
    case "examiner":
      return contract({
        questions: [
          {
            kind: "multiple_choice",
            prompt: "Which line is the base case?",
            options: [{ id: "a", text: "return 1 when n == 0" }, { id: "b", text: "return n * f(n - 1)" }],
            answer: "a",
            hints: ["Look for the line that does not call the function.", "Which line can run without recursion?", "Find the early return."],
            difficulty: 2,
            is_transfer: false,
            wrong_answer_misconceptions: [],
            rubric_criteria: [],
            rubric_mistakes: [],
            rubric_no_credit: [],
            rubric_partial_min: 0,
            run_code: "",
            run_language: "python",
          },
        ],
      });
    case "fact_examiner":
      return contract({
        questions: [
          {
            card_id: "card-1",
            span: "returns without calling itself",
            prompt: "What does a function do at its base case?",
            options: [{ id: "a", text: "Returns without calling itself" }, { id: "b", text: "Calls itself twice" }],
            answer: "a",
            hints: ["Think about when it stops.", "What does it not do?", "Read the card again."],
            difficulty: 1,
          },
        ],
      });
    case "entailment_judge":
      return contract({ judgments: [{ number: 1, verdict: "entailed", quote: "returns without calling itself" }] });
    case "teacher_notes":
      return contract({
        tldr: "A base case is the input where a recursive function stops.",
        key_ideas: ["Every recursive function needs a stopping input.", "The base case returns without calling itself."],
        worked_example_prompt: "",
        worked_example_answer: "",
        worked_example_steps: [],
        source_question_id: "",
        pitfalls: [],
        try_next: "Try tracing a call by hand.",
        visual: { kind: "none", title: "", source_question_id: "", nodes: [], edges: [], columns: [], rows: [], steps: [] },
      });
    case "notes_sheet":
      return {
        result: {
          title: "Base case revision",
          sections: [{ heading: "When to stop", points: [{ text: "Return directly at a stopping input.", cite: [1] }] }],
          self_check: ["When does a recursive function return directly?"],
        },
        evidence: [], confidence: 0.9, identified_uncertainties: [], recommended_next_action: "",
      };
    case "material_map":
      return { mappings: [{ chunk: "c1", concepts: ["base-case"] }], confidence: 0.9 };
    default:
      return undefined;
  }
}

import path from "node:path";
import { modulePrerequisites, recursionCurriculum, unilagCs100FirstSemester } from "@tutorio/content";
import { seedCurriculum, seedModulePrerequisites, seedModules } from "@tutorio/db";
import { createTestDb } from "@tutorio/db/testing";
import type { Provider, ProviderRequest } from "@tutorio/ai";
import { createFakeProviders } from "@tutorio/learning/testing";
import { dropQuestionReply, dropReply } from "./e2e-drops";
import { setE2EState } from "./e2e-mode";

/**
 * Loaded only in the run-through mode (see `isE2E`): an in-process Postgres (PGlite) with the recursion course
 * seeded, and fake model providers.
 */
export async function bootstrapE2E(): Promise<void> {
  // import.meta.dirname is not the source folder inside a Next bundle, so the migrations folder is named explicitly.
  const migrations = path.resolve(process.cwd(), "../../packages/db/drizzle");
  const db = await createTestDb(migrations);
  await seedCurriculum(db, recursionCurriculum);
  await seedModules(db, unilagCs100FirstSemester);
  await seedModulePrerequisites(db, modulePrerequisites);
  setE2EState({ db, providers: e2eProviders() });
}

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** The requested topic, read back from the planner prompt. */
const requestedTopic = (req: ProviderRequest): string => /<<<DATA requested-topic>>>\n([\s\S]*?)\n<<<END requested-topic>>>/.exec(req.user)?.[1] ?? "";

const contract = (result: unknown): unknown => ({ result, evidence: [], confidence: 0.9, identified_uncertainties: [], recommended_next_action: null });

const routingQuestions = [
  {
    code: "STA111", concept: "Basic concepts",
    items: [
      ["A survey records one age for each of 12 people. How many observations are there?", "12"],
      ["A class of 30 students is the population. You survey 8 of them. What is the sample size?", "8"],
      ["A chart compares red, blue and green responses. How many categories are compared?", "3"],
      ["A study records age and height for each participant. How many variables are recorded per participant?", "2"],
      ["A school samples 5 students from each of 4 classes. How many students are in the sample?", "20"],
    ],
  },
  {
    code: "LAG-CYB105", concept: "Introduction to SPSS",
    items: [
      ["SPSS Data View has one row for each of 15 people. How many cases are in the file?", "15"],
      ["SPSS Data View contains columns for age, height and year. How many variables are in the file?", "3"],
      ["An SPSS file starts with 7 cases. You add 4 cases. How many cases are in the file now?", "11"],
      ["An SPSS frequency table shows 6 respondents in one category and 9 in another. How many respondents are counted?", "15"],
      ["You combine survey files for two classes with 18 and 23 distinct students. How many rows should the combined SPSS file contain?", "41"],
    ],
  },
] as const;

/** Replies used by the two real module preparation jobs in the prerequisite browser walkthrough. */
function moduleRoutingReply(req: ProviderRequest): unknown {
  if (req.schemaName === "module_linker" && req.user.includes("<<<DATA prerequisite-map>>>\nSTA111\n") && req.user.includes("<<<DATA target-map>>>\nLAG-CYB105\n")) {
    return contract({ links: [{ concept: "b1", prerequisite: "a1", confidence: 0.9 }] });
  }
  if (req.schemaName === "examiner") {
    const course = routingQuestions.find((entry) => req.user.includes(`<<<DATA course-topic>>>\n${entry.code} `) && req.user.includes(`<<<DATA concept>>>\n${entry.concept}:`));
    if (course !== undefined) return contract({ questions: course.items.map(([prompt, answer], i) => ({
      kind: "exact_value", prompt: `${prompt} Enter a whole number.`, options: [], answer,
      hints: ["Identify what is being counted.", "Use the quantities in the question.", "Check that each item is counted once."],
      difficulty: 2, is_transfer: i === course.items.length - 1, wrong_answer_misconceptions: [],
      rubric_criteria: [], rubric_mistakes: [], rubric_no_credit: [], rubric_partial_min: 0, run_code: "", run_language: "python",
    })) });
  }
  if (req.schemaName === "solver") {
    const items = [...req.user.matchAll(/^Question (\d+):\n(.+)$/gm)];
    const questions = routingQuestions.flatMap((entry): readonly (readonly [string, string])[] => entry.items);
    const answers = items.flatMap(([, number, prompt]) => {
      const question = questions.find(([text]) => `${text} Enter a whole number.` === prompt);
      return question === undefined ? [] : [{ number: Number(number), answer: question[1] }];
    });
    if (items.length > 0 && items.length === answers.length) return contract({ answers });
  }
  return undefined;
}

/**
 * Fake providers for the walkthrough. The planner slows down for one topic so the generating screen can be seen,
 * refuses another so the refused state can be seen, and otherwise returns an unusable plan so the failed state can be
 * seen; study notes get real-looking text so the notes page reads like the product.
 */
/** The first passage's opening words, copied exactly so the real grounding check keeps what the fake writes. */
function firstPassageQuote(user: string): string | null {
  const match = /<<<DATA passages>>>\n\[1\] ([\s\S]*?)(?:\n\n\[2\] |\n<<<END passages>>>)/.exec(user);
  const words = (match?.[1] ?? "").split(/\s+/).filter((w) => w !== "").slice(0, 8);
  const quote = words.join(" ");
  return quote.length >= 12 ? quote : null;
}

/** Replies for the Phase 9 flashcard and study-pack quiz roles, grounded in the uploaded passage. */
function studyMaterialReply(req: ProviderRequest): unknown {
  const quote = firstPassageQuote(req.user);
  if (req.schemaName === "flashcards_write") {
    return contract({ cards: quote === null ? [] : [
      { chunk: 1, front: "What does this passage open with?", back: quote, quote },
      { chunk: 1, front: "Say the key idea of the first passage in your own words.", back: `It starts: ${quote}`, quote },
    ] });
  }
  if (req.schemaName === "study_pack_quiz") {
    return contract({ questions: quote === null ? [] : [{ chunk: 1, concept: 1, prompt: "Explain the main idea of the first passage in your own words.", quote }] });
  }
  return null;
}

function e2eProviders(): Provider[] {
  const wrap = (p: Provider): Provider => ({
    ...p,
    async complete(req) {
      if (req.schemaName === "planner" && /castle/i.test(requestedTopic(req))) await wait(2_500);
      return p.complete(req);
    },
  });
  return createFakeProviders({
    override: (req) => {
      if (req.schemaName === "past_paper_extract" && /university assignment/i.test(req.system)) {
        return contract({ paper: { year: "", session: "", semester: "", label: "" }, stems: [], items: [{ number: "1", parent: "", stem_key: "", prompt: "Explain the main idea in this question.", item_type: "short_answer", marks: "2", options: [], code: "", code_language: "", diagram_note: "", concept_labels: ["c1"], printed_answer: "" }] });
      }
      if (req.schemaName === "assignment_hint") return contract({ hint: "Identify the concept that is being tested." });
      if (req.schemaName === "assignment_draft_feedback") return contract({ strengths: ["You have started with a relevant idea."], gaps: ["Connect the idea to the question."], next_step: "Explain how the concept applies here." });
      if (req.schemaName === "assignment_worked_solution") return contract({ steps: ["Identify the concept.", "Apply it to the question.", "Check the result."], final_answer: "A clear explanation of the concept." });
      if (req.schemaName === "planner" && /castle/i.test(requestedTopic(req))) {
        return contract({ domain: "other", refusal: "History is outside what can be practised here.", canonical_topic: "", title: "", concepts: [] });
      }
      if (req.schemaName === "planner") {
        // Any other topic: a plan with no concepts, which the service reports as a failed build.
        return contract({ domain: "programming", refusal: "", canonical_topic: "", title: "", concepts: [] });
      }
      const studyMaterial = studyMaterialReply(req);
      if (studyMaterial !== null) return studyMaterial;
      const hasExcerpts = req.user.includes("<<<DATA uploaded-notes>>>\n[1]");
      if (req.schemaName === "notes_sheet") {
        return {
          result: {
            title: req.user.includes("<<<DATA outline-topic>>>") ? "Topic revision sheet" : "Module summary sheet",
            sections: [{ heading: "What to review", points: [{ text: "Explain the main idea in your own words.", cite: hasExcerpts ? [1] : [] }] }],
            self_check: ["How would you explain this topic to someone new?"],
          },
          evidence: [], confidence: 0.9, identified_uncertainties: [], recommended_next_action: "",
        };
      }
      // Class notes use the same planner and editor roles, but their editor returns a sheet, so they have their own replies.
      if (req.user.includes("<<<DATA class-title>>>")) {
        const classNotes = dropReply(req);
        if (classNotes !== undefined) return classNotes;
      }
      // Notes are written by sub-agents (A-010): a planner outline, one writer per section, then an editor whose output
      // has the same shape as the single teacher call, which is still the fallback.
      if (req.schemaName === "notes_planner") {
        return contract({
          sections: [
            { heading: "Calling a function", covers: "What happens when a function is called with arguments.", terms: ["argument"], notation: [] },
            { heading: "Returning a value", covers: "How return sends a value back and what happens without it.", terms: ["return", "None"], notation: [] },
          ],
        });
      }
      if (req.schemaName === "notes_writer") {
        return contract({
          explanation: "A function runs its body with the values you pass in and can send one value back with return.",
          key_ideas: ["Calling a function runs its body.", "return ends the function and gives back a value."],
        });
      }
      if (req.schemaName === "teacher_notes" || req.schemaName === "notes_editor") {
        return contract({
          tldr: "A function takes inputs, does some work and gives back a value with return.",
          key_ideas: ["Calling a function runs its body with the values you pass in." + (hasExcerpts ? " [1]" : ""), "return sends a value back to the caller and ends the function.", "A function with no return gives back None."],
          worked_example_prompt: "",
          worked_example_answer: "",
          worked_example_steps: [],
          source_question_id: "",
          pitfalls: [],
          try_next: "Trace a small call by hand and say what it returns.",
          visual: { kind: "none", title: "", source_question_id: "", nodes: [], edges: [], columns: [], rows: [], steps: [] },
        });
      }
      return dropReply(req) ?? moduleRoutingReply(req) ?? dropQuestionReply(req);
    },
  }).map(wrap);
}

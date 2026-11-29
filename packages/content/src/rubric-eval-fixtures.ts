import type { CriterionVerdict, Rubric } from "@tutorio/core";

// SYNTHETIC. Every answer and mark below was written by hand for tests of the E-017 harness. None is a real student
// answer and none is a real lecturer's mark; they say nothing about how well rubric grading works. Real GST111 marks
// are a human step (docs/14, section 8). The marker ids start with "synthetic-", which closes the gate whatever they score.

export const RUBRIC_EVAL_SYNTHETIC_NOTICE = "SYNTHETIC fixture for the E-017 harness tests; not real answers or marks.";

export interface SyntheticRubricRow {
  question_id: string;
  rubric: Rubric;
  prompt: string;
  answer: string;
  human_outcome: "incorrect" | "partially_correct" | "correct";
  human_criteria?: Record<string, CriterionVerdict>;
  marker_id: string;
}

const topicRubric: Rubric = {
  profile: "explain_concept",
  must_include: [
    { id: "main_idea", description: "States that a topic sentence expresses the main idea of the paragraph." },
    { id: "controls", description: "Says it controls or focuses the supporting sentences that follow." },
  ],
  common_mistakes: [{ id: "concluding", description: "Treats the topic sentence as the concluding sentence of the paragraph." }],
  no_credit: ["A topic sentence is a sentence about a topic."],
  partial_min: 1,
};

const meaningRubric: Rubric = {
  profile: "explain_concept",
  must_include: [
    { id: "denotation", description: "Defines denotation as the literal, dictionary meaning of a word." },
    { id: "connotation", description: "Defines connotation as the feelings or associations a word suggests beyond its literal meaning." },
  ],
  common_mistakes: [{ id: "swapped", description: "Swaps the two: gives the literal meaning as connotation." }],
  no_credit: ["They are both kinds of meaning."],
  partial_min: 1,
};

const registerRubric: Rubric = {
  profile: "explain_concept",
  must_include: [
    { id: "no_slang", description: "Says formal register avoids slang, contractions or casual expressions." },
    { id: "precise", description: "Says formal register uses precise, impersonal or technical vocabulary." },
  ],
  common_mistakes: [],
  no_credit: ["Formal register is the way you talk in formal places."],
  partial_min: 1,
};

const T = "Explain what a topic sentence is and what it does in a paragraph.";
const D = "Distinguish between denotation and connotation, with the meaning of each.";
const R = "State two features of formal register in written English.";

const m1 = "synthetic-marker-1";
const m2 = "synthetic-marker-2";

export const RUBRIC_EVAL_SYNTHETIC_ROWS: readonly SyntheticRubricRow[] = [
  { question_id: "synthetic-topic-sentence", rubric: topicRubric, prompt: T, answer: "A topic sentence states the main idea of a paragraph, and the other sentences support and develop it, so it guides everything that follows.", human_outcome: "correct", human_criteria: { main_idea: "met", controls: "met" }, marker_id: m1 },
  { question_id: "synthetic-topic-sentence", rubric: topicRubric, prompt: T, answer: "It is the sentence that tells the reader the main point of the paragraph.", human_outcome: "partially_correct", human_criteria: { main_idea: "met", controls: "not_met" }, marker_id: m1 },
  { question_id: "synthetic-topic-sentence", rubric: topicRubric, prompt: T, answer: "It is the last sentence that wraps up the paragraph and sums up what was said.", human_outcome: "incorrect", human_criteria: { main_idea: "partly_met", controls: "not_met" }, marker_id: m1 },
  { question_id: "synthetic-topic-sentence", rubric: topicRubric, prompt: T, answer: "A sentence about a topic.", human_outcome: "incorrect", human_criteria: { main_idea: "not_met", controls: "not_met" }, marker_id: m1 },

  { question_id: "synthetic-denotation", rubric: meaningRubric, prompt: D, answer: "Denotation is the literal dictionary meaning of a word; connotation is the emotions and associations the word carries, so 'home' denotes a dwelling but connotes warmth.", human_outcome: "correct", human_criteria: { denotation: "met", connotation: "met" }, marker_id: m1 },
  { question_id: "synthetic-denotation", rubric: meaningRubric, prompt: D, answer: "Denotation is what the dictionary says a word means.", human_outcome: "partially_correct", human_criteria: { denotation: "met", connotation: "not_met" }, marker_id: m1 },
  { question_id: "synthetic-denotation", rubric: meaningRubric, prompt: D, answer: "Connotation is the dictionary meaning and denotation is the feeling a word gives.", human_outcome: "incorrect", human_criteria: { denotation: "not_met", connotation: "not_met" }, marker_id: m1 },
  { question_id: "synthetic-denotation", rubric: meaningRubric, prompt: D, answer: "Both are ways a word can have meaning in a sentence.", human_outcome: "incorrect", human_criteria: { denotation: "not_met", connotation: "not_met" }, marker_id: m1 },

  { question_id: "synthetic-register", rubric: registerRubric, prompt: R, answer: "It avoids slang and contractions such as 'gonna' or 'don't', and it prefers exact, impersonal words.", human_outcome: "correct", human_criteria: { no_slang: "met", precise: "met" }, marker_id: m1 },
  { question_id: "synthetic-register", rubric: registerRubric, prompt: R, answer: "It does not use slang or casual phrases.", human_outcome: "partially_correct", human_criteria: { no_slang: "met", precise: "not_met" }, marker_id: m1 },
  { question_id: "synthetic-register", rubric: registerRubric, prompt: R, answer: "It is how people speak to their friends in a relaxed way.", human_outcome: "incorrect", human_criteria: { no_slang: "not_met", precise: "not_met" }, marker_id: m1 },
  { question_id: "synthetic-register", rubric: registerRubric, prompt: R, answer: "It is long and has big words.", human_outcome: "incorrect", human_criteria: { no_slang: "not_met", precise: "partly_met" }, marker_id: m1 },

  // A second marker on three answers: two agree with the first, one splits (partially_correct against correct).
  { question_id: "synthetic-topic-sentence", rubric: topicRubric, prompt: T, answer: "A topic sentence states the main idea of a paragraph, and the other sentences support and develop it, so it guides everything that follows.", human_outcome: "correct", marker_id: m2 },
  { question_id: "synthetic-denotation", rubric: meaningRubric, prompt: D, answer: "Denotation is what the dictionary says a word means.", human_outcome: "partially_correct", marker_id: m2 },
  { question_id: "synthetic-register", rubric: registerRubric, prompt: R, answer: "It avoids slang and contractions such as 'gonna' or 'don't', and it prefers exact, impersonal words.", human_outcome: "partially_correct", marker_id: m2 },
];

import { cleanTyping, compareAnswer, type MisconceptionType, type Question } from "@tutorio/core";

/** Same normalization as core's deterministic grader, so catalog matching agrees with grading. */
export function normalize(s: string): string {
  return cleanTyping(s).trim().replace(/\s+/g, " ").toLowerCase();
}

function equivalent(a: string, b: string): boolean {
  return compareAnswer(a, b);
}

/** Indicators look like "<questionId>: <value>"; the value is an MC option id or an exact answer. */
export function matchMisconception(
  question: Question,
  response: string,
  catalog: readonly MisconceptionType[],
): MisconceptionType | null {
  const given = normalize(response);
  for (const m of catalog) {
    if (!question.concept_ids.includes(m.concept_id)) continue;
    for (const indicator of m.indicators) {
      const sep = indicator.indexOf(": ");
      if (sep < 0 || indicator.slice(0, sep).trim() !== question.id) continue;
      if (equivalent(normalize(indicator.slice(sep + 2)), given)) return m;
    }
  }
  return null;
}

/** Answer strings a hint below the full-solution level must not contain. */
function protectedAnswers(q: Question): string[] {
  if (q.answer_type === "free_text") {
    return [
      ...(q.expected_answer === undefined ? [] : [q.expected_answer]),
      ...(q.rubric?.must_include.map((criterion) => criterion.description) ?? []),
    ];
  }
  if (q.expected_answer === undefined) return [];
  if (q.answer_type === "exact_value" || q.answer_type === "code") return [q.expected_answer];
  const text = q.options?.find((o) => o.id === q.expected_answer)?.text;
  return text === undefined ? [] : [text];
}

const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const NUMBER_WORDS: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17,
  eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60,
  seventy: 70, eighty: 80, ninety: 90,
};

const NUMBER_WORD_PATTERN = "zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million|billion";
const NUMBER_PHRASE = "(?:" + NUMBER_WORD_PATTERN + ")(?:[ -]+(?:" + NUMBER_WORD_PATTERN + "))*";
const NUMBER_RANGE_PHRASE = "(?:" + NUMBER_WORD_PATTERN + ")(?:[ -]+(?:" + NUMBER_WORD_PATTERN + "))*";

function parseUnderThousand(words: string[]): number | null {
  if (words.length === 0) return null;
  const hundred = words.indexOf("hundred");
  if (hundred >= 0) {
    if (hundred !== 1) return null;
    const hundreds = NUMBER_WORDS[words[0] ?? ""];
    if (hundreds === undefined || hundreds < 1 || hundreds > 99) return null;
    const rest = words.slice(2);
    if (rest[0] === "and") rest.shift();
    if (rest.includes("and")) return null;
    if (rest.length === 0) return hundreds * 100;
    if (hundreds > 9) return null;
    const small = parseUnderThousand(rest);
    return small !== null && small > 0 && small < 100 ? hundreds * 100 + small : null;
  }
  if (words.length === 1) {
    const value = NUMBER_WORDS[words[0] ?? ""];
    return value !== undefined && (value < 20 || value >= 20 && value <= 90 && value % 10 === 0) ? value : null;
  }
  if (words.length === 2) {
    const tens = NUMBER_WORDS[words[0] ?? ""];
    const ones = NUMBER_WORDS[words[1] ?? ""];
    return tens !== undefined && tens >= 20 && ones !== undefined && ones > 0 && ones < 10 ? tens + ones : null;
  }
  return null;
}

function parseNumberWords(phrase: string): number | null {
  let rest = phrase.toLowerCase().split(/[ -]+/).filter(Boolean);
  let total = 0;
  for (const [scaleWord, scale] of [["billion", 1_000_000_000], ["million", 1_000_000], ["thousand", 1_000]] as const) {
    const index = rest.indexOf(scaleWord);
    if (index < 0) continue;
    const groupWords = rest.slice(0, index);
    if (groupWords.at(-1) === "and") groupWords.pop();
    const group = parseUnderThousand(groupWords);
    if (group === null || group === 0) return null;
    total += group * scale;
    rest = rest.slice(index + 1);
    if (rest[0] === "and") rest.shift();
  }
  if (rest.some((word) => word === "thousand" || word === "million" || word === "billion")) return null;
  if (rest.at(-1) === "and") rest.pop();
  if (rest.length === 0) return total;
  const tail = parseUnderThousand(rest);
  return tail === null ? null : total + tail;
}

function hasAnswerContext(haystack: string, start: number, end: number): boolean {
  const before = haystack.slice(Math.max(0, start - 48), start);
  const after = haystack.slice(end, Math.min(haystack.length, end + 20));
  return /\b(?:answer|result|value|total|sum)\s+(?:is|was|equals?|comes to)\s*$/.test(before) ||
    /\b(?:equals?|is equal to|you get|we get|comes to)\s*$/.test(before) ||
    /^\s*(?:as the answer|as a result)\b/.test(after);
}

function numericAnswerLeaks(haystack: string, answer: string): boolean {
  // Multi-line exact answers are output sequences. Their individual numbers are ordinary
  // language too, so protect the sequence as a whole via the exact-answer check below.
  if (answer.includes("\n")) return false;
  const values = [...new Set((answer.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number).filter(Number.isFinite))];
  if (values.length === 0) return false;
  const wordScan = haystack.replace(/\b(hundred|thousand|million|billion)\s+and\s+/g, (phrase) => phrase.replace(/and/g, "   "));
  const numberWords = new RegExp("\\b" + NUMBER_PHRASE + "\\b", "g");
  for (const match of wordScan.matchAll(numberWords)) {
    const value = parseNumberWords(match[0]);
    if (value === null || !values.includes(value)) continue;
    // Bare "one" and "zero" commonly occur outside answer statements ("one step", "zero-based").
    if ((value === 0 || value === 1) && !hasAnswerContext(haystack, match.index, match.index + match[0].length)) continue;
    return true;
  }
  for (const value of values) {
    const wordRanges = [
      new RegExp("between\\s+(" + NUMBER_RANGE_PHRASE + ")\\s+and\\s+(" + NUMBER_RANGE_PHRASE + ")", "g"),
      new RegExp("from\\s+(" + NUMBER_RANGE_PHRASE + ")\\s+to\\s+(" + NUMBER_RANGE_PHRASE + ")", "g"),
      new RegExp("\\b(" + NUMBER_RANGE_PHRASE + ")\\s+to\\s+(" + NUMBER_RANGE_PHRASE + ")\\b", "g"),
    ];
    for (const range of wordRanges) {
      for (const match of haystack.matchAll(range)) {
        const a = match[1] === undefined ? null : parseNumberWords(match[1]);
        const b = match[2] === undefined ? null : parseNumberWords(match[2]);
        if (a !== null && b !== null && Math.abs(b - a) <= 10 && Math.min(a, b) <= value && value <= Math.max(a, b)) return true;
      }
    }

    const num = "(-?\\d+(?:\\.\\d+)?|[a-z]+)";
    const ranges = [
      new RegExp(`between\\s+${num}\\s+and\\s+${num}`, "g"),
      new RegExp(`more than\\s+${num}\\s+and less than\\s+${num}`, "g"),
      new RegExp(`less than\\s+${num}\\s+and more than\\s+${num}`, "g"),
      new RegExp(`from\\s+${num}\\s+to\\s+${num}`, "g"),
      new RegExp(`\\b${num}\\s+to\\s+${num}\\b`, "g"),
    ];
    for (const range of ranges) {
      for (const match of haystack.matchAll(range)) {
        const bounds = match.slice(1).map((token) => /^-?\d/.test(token) ? Number(token) : NUMBER_WORDS[token]).filter((n) => n !== undefined);
        if (bounds.length < 2) continue;
        const [a, b] = bounds;
        if (a !== undefined && b !== undefined && Math.min(a, b) <= value && value <= Math.max(a, b) && Math.abs(b - a) <= 10) return true;
      }
    }
  }
  return false;
}

/**
 * A multiple-choice hint can give the answer away by naming the correct option's letter ("the correct choice is (B)",
 * "option B", "answer: B") without its text. Option letters are also ordinary words ("a", "i") and maths variables, so a
 * bare letter counts only after an option cue, in brackets, or at the end of an "answer is" clause.
 */
function optionIdLeaks(q: Question, haystack: string): boolean {
  if (q.answer_type !== "multiple_choice" || q.expected_answer === undefined) return false;
  const expected = q.expected_answer;
  if (!(q.options ?? []).some((o) => o.id === expected)) return false;
  const id = normalize(expected).replace(/[^a-z0-9]/g, "");
  if (id === "" || id.length > 3) return false;
  const end = "(?![a-z0-9_])";
  const bracketed = `[([]\\s*${escapeRegExp(id)}\\s*[)\\]]`;
  const token = `(?:${bracketed}|${escapeRegExp(id)}${end})`;
  const bareAtClauseEnd = `${escapeRegExp(id)}(?=\\s*(?:$|[.,;:!?)]))`;
  const patterns = [
    // "option b", "choice (b)", "letter b"
    `\\b(?:option|choice|letter)\\s*[:=-]?\\s*${token}`,
    // "answer: b", "answer = (b)"
    `\\banswer\\s*[:=]\\s*(?:${bracketed}|${bareAtClauseEnd})`,
    // "the correct choice is (b)", "the answer is b.", "it should be choice [b]"
    `\\b(?:answer|choice|option|it)(?:'s|\\s+(?:is|was|would be|should be|must be))\\s+(?:${bracketed}|${bareAtClauseEnd})`,
    // "pick (b)", "choose [b]"
    `\\b(?:pick|choose|select|go with|tick|circle)\\s+${bracketed}`,
  ];
  return patterns.some((p) => new RegExp(p).test(haystack));
}

/**
 * Short answers (most exact answers are single digits) are matched as whole tokens, so "5" is caught
 * in "the answer is 5" but not inside "15". A false positive only swaps in the authored or generic hint.
 */
export function leaksAnswer(q: Question, hint: string): boolean {
  const haystack = normalize(hint);
  return protectedAnswers(q).some((a) => {
    const needle = normalize(a);
    if (needle === "") return false;
    if (needle.length > 3) return haystack.includes(needle);
    return new RegExp(`(^|[^a-z0-9_])${escapeRegExp(needle)}($|[^a-z0-9_])`).test(haystack);
  }) || protectedAnswers(q).some((answer) => numericAnswerLeaks(haystack, answer)) || optionIdLeaks(q, haystack);
}

const GENERIC_HINTS: Record<number, string> = {
  1: "Re-read the question slowly and decide exactly what it is asking you to find.",
  2: "Work through it one step at a time and write down what changes at each step.",
  3: "Compare your reasoning with the key idea of this concept and look for the step where they differ.",
  4: "Write out every intermediate result in order; the final step should only combine the results before it.",
};

export const genericHint = (level: number): string =>
  GENERIC_HINTS[Math.min(Math.max(level, 1), 4)] ?? "Re-read the question and take it one step at a time.";

/** Deterministic full solution used when the Teacher is unavailable at level 5. */
export function revealedSolution(q: Question): string | null {
  if (q.expected_answer === undefined) return null;
  if (q.answer_type === "multiple_choice") {
    const text = q.options?.find((o) => o.id === q.expected_answer)?.text;
    return `The correct choice is ${q.expected_answer}${text === undefined ? "" : `: ${text}`}.`;
  }
  if (q.answer_type === "exact_value") return `The expected answer is ${q.expected_answer}.`;
  if (q.answer_type === "code") return `The program should print:\n${q.expected_answer}`;
  return null;
}

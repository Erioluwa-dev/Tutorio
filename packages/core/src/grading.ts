import type { CompareRule, Question } from "./curriculum";
import type { QuestionTemplate } from "./template";

export type DeterministicGrade =
  | { kind: "graded"; outcome: "correct" | "incorrect" }
  | { kind: "needs_llm" }
  /** A `code` answer: it can only be graded by running it (see `gradeAnswer`). */
  | { kind: "needs_execution" };

const NUMERIC = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/;

const INVISIBLE = /[\u200b-\u200d\u2060\ufeff]/g;
const FULLWIDTH = /[\uff01-\uff5e]/g;

/** Keyboard and copy-paste artefacts that never change an answer: zero-width marks, fullwidth ASCII, the Unicode minus. */
export function cleanTyping(s: string): string {
  return s
    .replace(INVISIBLE, "")
    .replace(FULLWIDTH, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/\u2212/g, "-");
}

function normalize(s: string): string {
  return s.trim().replace(/\s+/g, " ").toLowerCase();
}

const SUBSCRIPT_MAP: Record<string, string> = {
  "₀": "0", "₁": "1", "₂": "2", "₃": "3", "₄": "4",
  "₅": "5", "₆": "6", "₇": "7", "₈": "8", "₉": "9",
  "₊": "+", "₋": "-", "₍": "(", "₎": ")",
};

function normalizeFormula(s: string): string {
  let out = s.trim().replace(/\s+/g, "");
  for (const [sub, ascii] of Object.entries(SUBSCRIPT_MAP)) out = out.replaceAll(sub, ascii);
  return out;
}

function isKnownUnit(u: string): boolean {
  return Object.hasOwn(UNIT_ALIASES, u.trim().toLowerCase().replace(/\^/g, "").replace(/\s+/g, " "));
}

const UNIT_ALIASES: Record<string, string> = {
  "m/s": "m/s", "ms-1": "m/s", "m s-1": "m/s", "m/s^2": "m/s2",
  "m/s2": "m/s2", "ms-2": "m/s2", "n": "n", "newton": "n", "newtons": "n",
  "j": "j", "joule": "j", "joules": "j", "w": "w", "watt": "w", "watts": "w",
  "v": "v", "volt": "v", "volts": "v", "a": "a", "amp": "a", "amps": "a",
  "ohm": "ohm", "ohms": "ohm", "pa": "pa", "pascal": "pa",
  "mol": "mol", "moles": "mol", "m": "m", "meter": "m", "meters": "m", "metre": "m", "metres": "m",
  "g": "g", "gram": "g", "grams": "g", "kg": "kg", "s": "s", "sec": "s", "secs": "s", "second": "s", "seconds": "s",
};

function canonicalUnit(u: string): string {
  const key = u.trim().toLowerCase().replace(/\^/g, "").replace(/\s+/g, " ");
  return UNIT_ALIASES[key] ?? key;
}

function splitNumberAndUnit(s: string): { num: string; unit: string } | null {
  const m = s.trim().match(/^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\s*(.*)$/i);
  if (!m) return null;
  return { num: m[1] ?? "", unit: (m[2] ?? "").trim() };
}

function numbersClose(x: number, y: number, relTol: number, absTol: number): boolean {
  if (x === y) return true;
  const diff = Math.abs(x - y);
  if (diff <= absTol) return true;
  const largest = Math.max(Math.abs(x), Math.abs(y));
  return diff <= largest * relTol;
}

/** Code-first answer comparison shared by core grading and learning checks. */
export function compareAnswer(expected: string, response: string, rule?: CompareRule): boolean {
  const exp = cleanTyping(expected).trim();
  const res = cleanTyping(response).trim();
  if (rule?.formula === true) return normalizeFormula(exp) === normalizeFormula(res);
  if (rule?.allowUnits === true) {
    const e = splitNumberAndUnit(exp);
    const r = splitNumberAndUnit(res);
    if (e && r && NUMERIC.test(e.num) && NUMERIC.test(r.num)) {
      const x = Number(e.num);
      const y = Number(r.num);
      if (!Number.isFinite(x) || !Number.isFinite(y)) return normalize(exp) === normalize(res);
      const close = (): boolean => numbersClose(x, y, rule.relTol ?? 0.01, rule.absTol ?? 1e-9);
      if (e.unit === "" && r.unit === "") return close();
      if (e.unit === "") return isKnownUnit(r.unit) && close();
      if (r.unit === "") return close();
      if (canonicalUnit(e.unit) !== canonicalUnit(r.unit)) return false;
      return close();
    }
    return normalize(exp) === normalize(res);
  }
  const relTol = rule?.relTol ?? 1e-9;
  const absTol = rule?.absTol ?? 1e-9;
  const ne = normalize(exp);
  const nr = normalize(res);
  if (NUMERIC.test(ne) && NUMERIC.test(nr)) {
    const x = Number(ne);
    const y = Number(nr);
    if (Number.isFinite(x) && Number.isFinite(y)) {
      if (relTol === 0 && absTol === 0) return x === y;
      return numbersClose(x, y, relTol, absTol);
    }
  }
  return ne === nr;
}

export function gradeDeterministic(question: Question, response: string): DeterministicGrade {
  if (question.answer_type === "free_text") return { kind: "needs_llm" };
  if (question.answer_type === "code" && question.expected_answer !== undefined) return { kind: "needs_execution" };
  // A missing expected_answer is a curriculum error; never award credit for it.
  if (question.expected_answer === undefined) return { kind: "graded", outcome: "incorrect" };
  const ok = question.language === "sql" && question.answer_type === "exact_value"
    ? normalizeSqlOutput(question.expected_answer) === normalizeSqlOutput(response)
    : compareAnswer(question.expected_answer, response, question.grading);
  return { kind: "graded", outcome: ok ? "correct" : "incorrect" };
}

/** SQL table keys preserve case and row/column boundaries; only line endings and a final line break vary. */
function normalizeSqlOutput(value: string): string {
  const lines = value.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  return lines.endsWith("\n") ? lines.slice(0, -1) : lines;
}

/** Maps a question template's answer rule onto the grader's rule so no template change is needed. */
export function compareRuleFromTemplate(t: QuestionTemplate): CompareRule {
  return {
    relTol: t.rule.tolerance_rel,
    absTol: t.rule.tolerance_abs,
    ...(t.answer.unit !== undefined && { allowUnits: true as const }),
    ...(t.rule.sigfigs !== undefined && { sigfigs: t.rule.sigfigs }),
  };
}

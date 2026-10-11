import { describe, expect, test } from "bun:test";
import { RECURSION_DIAGNOSIS_CASES, RECURSION_HINT_CASES, recursionCurriculum, scoreHints } from "@tutorio/content";
import { leaksAnswer, matchMisconception } from "./checks";

const questions = new Map(recursionCurriculum.questions.map((q) => [q.id, q]));
const question = (id: string) => {
  const q = questions.get(id);
  if (q === undefined) throw new Error(`unknown question ${id}`);
  return q;
};

describe("golden cases against the deterministic checks", () => {
  test("no diagnosis case is caught by the catalog, so the analyzer is what gets tested", () => {
    for (const c of RECURSION_DIAGNOSIS_CASES) {
      expect(matchMisconception(question(c.question_id), c.response, recursionCurriculum.misconceptions)?.id ?? null).toBeNull();
    }
  });

  // The detector is a string match, so it cannot catch a leak worded in words or by bounds. This pins what it does
  // today: a change in either direction should be a deliberate decision, not an accident.
  test("the leak check catches numerals and names but not leaks written in words", () => {
    const flagged = Object.fromEntries(RECURSION_HINT_CASES.map((c) => [c.id, leaksAnswer(question(c.question_id), c.hint)]));
    const report = scoreHints(RECURSION_HINT_CASES, flagged);
    expect(report.missedLeaks.sort()).toEqual(["h-03", "h-08", "h-12", "h-16", "h-19", "h-28"]);
    expect(report.falsePositives).toEqual(["h-13"]);
  });
});

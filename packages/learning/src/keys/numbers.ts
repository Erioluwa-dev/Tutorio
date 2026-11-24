/**
 * Question numbers as mark schemes write them ("Q1 (b)(ii)", "1.b.ii", "2a") in the form extraction stores them
 * ("1b(ii)"), so a mark scheme matches its paper's items deterministically (D-22).
 *
 * The same rules as E-005's `normalizeItemNumber` (core `past-paper.ts`, not merged when E-007 was built). At merge,
 * this should be replaced by an import of that function so there is one definition.
 */
const MAX_NUMBER_CHARS = 20;

export function normalizeNumber(raw: string): string | null {
  let s = raw.normalize("NFKC").trim().toLowerCase();
  s = s.replace(/^(?:question|ques|qn|q)\s*\.?\s*(?:no\.?|number)?\s*/, "").replace(/^(?:no\.?|number)\s*/, "");
  const main = /^(\d{1,3}(?:\.\d{1,2})?)/.exec(s);
  if (main === null) return null;
  const rest = s.slice(main[1]?.length ?? 0).replace(/[\s.:\-_]+/g, "");
  let out = main[1] ?? "";
  if (rest === "") return out;
  const levels: string[] = [];
  let i = 0;
  while (i < rest.length) {
    if (rest[i] === "(") {
      const close = rest.indexOf(")", i);
      if (close < 0) return null;
      levels.push(rest.slice(i + 1, close));
      i = close + 1;
    } else if (rest[i] === ")") {
      i += 1;
    } else {
      let j = i;
      while (j < rest.length && rest[j] !== "(" && rest[j] !== ")") j += 1;
      const run = rest.slice(i, j);
      if (levels.length === 0 && run.length > 1) {
        levels.push(run.slice(0, 1));
        levels.push(run.slice(1));
      } else {
        levels.push(run);
      }
      i = j;
    }
  }
  if (levels.length > 3 || levels.some((l) => !/^[a-z]{1,6}$/.test(l)) || (levels[0]?.length ?? 0) !== 1) return null;
  out += levels[0] ?? "";
  for (const l of levels.slice(1)) out += `(${l})`;
  return out.length <= MAX_NUMBER_CHARS ? out : null;
}

/** An option id as a mark scheme or a solver writes it ("B", "(b)", "b.", "Option B") as the stored id, or null. */
export function normalizeOptionId(raw: string): string | null {
  const m = /^\s*(?:option\s+)?\(?([a-h])\)?\s*[.):]?\s*$/i.exec(raw);
  return m?.[1]?.toLowerCase() ?? null;
}

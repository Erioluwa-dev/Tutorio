import { parseRichText } from "./rich-text-parse";

// Formulas are not rendered specially (RichText shows them as text), but they are unpronounceable, so skip them.
const FORMULA = /\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|\\\([\s\S]+?\\\)|\$[^$\s][^$\n]*[^$\s]\$|\$[^$\s]\$/g;
const INLINE_CODE = /`[^`\n]*`/g;

/** Turns displayed content into text for speech: prose is kept; code and formulas are skipped. */
export function toSpeakableText(...texts: (string | null | undefined)[]): string {
  const spoken: string[] = [];
  for (const text of texts) {
    if (!text) continue;
    for (const block of parseRichText(text)) {
      if (block.kind === "code") continue;
      const prose = block.text.replace(FORMULA, " ").replace(INLINE_CODE, " ").replace(/\s+/g, " ").trim();
      // A paragraph that was only code or formula leaves nothing worth saying.
      if (/[\p{L}\p{N}]/u.test(prose)) spoken.push(prose);
    }
  }
  return spoken.join("\n");
}

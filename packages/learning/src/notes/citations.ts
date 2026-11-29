import type { Citation, StudyNoteContent } from "@tutorio/core";

type CitedNote = Extract<StudyNoteContent, { schemaVersion: 2 }>;

// Match delimited code before plain bracketed references, including attached ones.
const codeOrCitation = /(`+)[\s\S]*?\1|([ \t]*)\\?\[(\d+)\]/g;

function editMarkers(text: string, replace: (space: string, n: number) => string): string {
  return text.replace(codeOrCitation, (match: string, _code: string | undefined, space: string | undefined, digits: string | undefined) =>
    digits === undefined ? match : replace(space ?? "", Number(digits)));
}

export const stripNoteMarkers = (text: string): string => editMarkers(text, () => "");

/** Keep only supported references that still occur in the note's ideas or worked steps. */
export function applyNoteCitations(content: CitedNote, refs: readonly Citation[]): CitedNote {
  const allowed = new Set(refs.map((ref) => ref.n));
  const used = new Set<number>();
  const cite = (text: string): string => editMarkers(text, (space, n) => {
    if (!allowed.has(n)) return "";
    used.add(n);
    return space + "[" + String(n) + "]";
  });
  const citedLines = (lines: string[]): string[] => lines.map(cite).filter((line) => line.trim() !== "");
  const example = content.workedExample;
  return {
    ...content,
    keyIdeas: citedLines(content.keyIdeas),
    workedExample: example === null ? null : { ...example, steps: citedLines(example.steps) },
    citations: refs.filter((ref) => used.has(ref.n)),
  };
}

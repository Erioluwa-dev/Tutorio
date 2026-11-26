import type { Citation, StudyNoteContent } from "@tutorio/core";

type CitedNote = Extract<StudyNoteContent, { schemaVersion: 2 }>;

const codeOrCitation = /(`+)[\s\S]*?\1|([ \t]*)\[(\d+)\]/g;
// Bare indexing such as values[0] shares the same brackets as a citation.
const plainIndex = /(?:\b[a-z_$][\w$]*|\b[\w$]+(?:\.[\w$]+)+|\b[\w$]+\([^()\n]*\))(?:\[[^\]\n]+\])*$/;

function editMarkers(text: string, replace: (space: string, n: number) => string): string {
  return text.replace(codeOrCitation, (match: string, _code: string | undefined, space: string | undefined, digits: string | undefined, offset: number) => {
    if (digits === undefined) return match;
    const before = text.slice(0, offset);
    if (space === "" && (before.endsWith("\\") || plainIndex.test(before))) return match;
    return replace(space ?? "", Number(digits));
  });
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

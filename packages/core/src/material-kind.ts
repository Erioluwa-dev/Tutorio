/**
 * What an uploaded file is for (E-003). The student confirms the type; `suggestMaterialKind` only preselects one from
 * the file name with fixed rules, so the suggestion is free, instant and the same every time. No model is involved.
 */
export const MATERIAL_KINDS = ["syllabus", "notes", "past_paper", "mark_scheme", "assignment", "timetable", "other"] as const;
export type MaterialKind = (typeof MATERIAL_KINDS)[number];

export const DEFAULT_MATERIAL_KIND: MaterialKind = "notes";

export const MATERIAL_KIND_LABELS: Record<MaterialKind, string> = {
  syllabus: "Syllabus or course outline",
  notes: "Lecture notes",
  past_paper: "Past paper or past questions",
  mark_scheme: "Mark scheme or solutions",
  assignment: "Assignment",
  timetable: "Timetable or exam schedule",
  other: "Other",
};

export function isMaterialKind(value: unknown): value is MaterialKind {
  return typeof value === "string" && (MATERIAL_KINDS as readonly string[]).includes(value);
}

/** Lower-case words only: the extension, separators and punctuation are gone, so `\b` matches behave. */
function words(fileName: string): string {
  const base = fileName.split(/[\\/]/).pop() ?? "";
  const noExt = base.replace(/\.[a-z0-9]{1,5}$/i, "");
  return ` ${noExt.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()} `;
}

const MARK_SCHEME = /\b(marking (scheme|guide)|mark scheme|solutions?|answers?|answer (key|sheet)|memo)\b/;
const TIMETABLE = /\b(time ?table|schedule)\b/;
const SYLLABUS = /\b(syllabus|outline|course (outline|description|content)|curriculum)\b/;
const ASSIGNMENT = /\b(assignments?|homework|hw|tutorial sheet|problem set)\b/;
// Strong signals that the file is a paper, whatever else the name says.
const PAPER_STRONG = /\b(pqs?|past (questions?|papers?)|question papers?|exam papers?)\b/;
const PAPER_WEAK = /\b(exams?|examinations?|mid ?sem(ester)?|quiz|test)\b/;
// A plausible calendar year (2019 from "2019-2020" or "2019/20"), not any four digits.
const YEAR = /\b(19[89]\d|20[0-4]\d)\b/;
const NOTES = /\b(notes?|slides?|lectures?|handouts?|summary|summaries|textbook)\b/;

/**
 * Rules run in this order, first match wins:
 * 1. mark scheme or solutions, 2. timetable (so "exam timetable" is not a paper), 3. syllabus,
 * 4. past paper by strong words (PQ, past questions), 5. assignment,
 * 6. notes words ("exam revision notes" and "lecture notes 2024" stay notes),
 * 7. past paper by weak signals (exam, test, a year), 8. notes, the default.
 */
export function suggestMaterialKind(fileName: string): MaterialKind {
  const w = words(fileName);
  if (MARK_SCHEME.test(w)) return "mark_scheme";
  if (TIMETABLE.test(w)) return "timetable";
  if (SYLLABUS.test(w)) return "syllabus";
  if (PAPER_STRONG.test(w)) return "past_paper";
  if (ASSIGNMENT.test(w)) return "assignment";
  if (NOTES.test(w)) return "notes";
  if (PAPER_WEAK.test(w) || YEAR.test(w)) return "past_paper";
  return DEFAULT_MATERIAL_KIND;
}

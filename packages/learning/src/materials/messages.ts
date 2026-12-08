import { MATERIAL_LIMITS } from "./limits";

/** Reasons an upload is turned away before anything is stored, or fails while it is read. */
export type MaterialErrorCode =
  | "not_found"
  | "empty_file"
  | "too_large"
  | "unsupported_type"
  | "daily_limit"
  | "storage_unavailable"
  | "invalid_query"
  | "cannot_reread"
  | "invalid_drop"
  | "drop_full"
  | "topic_limit"
  // Recorded on the upload when processing fails:
  | "unreadable"
  | "too_long"
  | "no_text"
  | "ai_unavailable"
  | "timed_out"
  | "processing_failed";

/** Notices on an upload that is still usable. */
export type MaterialNoteCode = "truncated";

const mb = (bytes: number): string => String(Math.round(bytes / (1024 * 1024)));

const MESSAGES: Record<MaterialErrorCode | MaterialNoteCode, string> = {
  not_found: "We could not find that. It may have been removed.",
  empty_file: "That file is empty. Choose a different one.",
  too_large: `That file is larger than ${mb(MATERIAL_LIMITS.maxFileBytes)} MB. Try a smaller file, or split it into parts.`,
  unsupported_type: "We can read PDF, Word (.docx), PNG, JPEG, WebP and HEIC files. That file looks like a different type, whatever its name says.",
  daily_limit: "You've reached today's upload limit. Try again tomorrow.",
  storage_unavailable: "We could not save your file just now. Please try again in a few minutes.",
  invalid_query: "Type a word or phrase to look for in your notes.",
  cannot_reread: "That file was read directly, so there is nothing to read again. Only pictures and scanned pages can be read again.",
  invalid_drop: "Give the class a title (up to 120 characters) and the day it took place.",
  drop_full: "That class already has 30 files. Start another class for the rest.",
  topic_limit: "You've added 5 topics today. You can add more tomorrow.",
  unreadable: "We could not read that file. It may be damaged or protected with a password.",
  too_long: "That document is too long for us to read. Try splitting it into smaller files.",
  no_text: "We could not find any readable text in that file.",
  ai_unavailable: "We could not read the text in that file right now. Please try again later.",
  timed_out: "Reading that file took too long and stopped. Delete it and try again.",
  processing_failed: "Something went wrong while reading that file. Delete it and try again.",
  truncated: "The file was very long, so only the first part was read.",
};

export function materialMessage(code: string): string {
  const known: Partial<Record<string, string>> = MESSAGES;
  return known[code] ?? "Something went wrong. Please try again.";
}

/** Shown on the upload form before any file is chosen (docs/07: faces, names and ID documents). */
export const UPLOAD_NOTICE =
  "Don't upload photos of people, or pages with names, ID documents or other personal details. We read the text in your files to help you study, " +
  "and remove location and camera details from photos before saving them.";

// Client-safe: no server imports, so the photo control can use these without pulling the server packages into the bundle.

/** Shown before the student chooses a photo (docs/07: faces, names and ID documents). */
export const WORKING_PHOTO_NOTICE =
  "Photograph only your written working. Leave out faces, names and ID documents. We read the photo to type it out for you, " +
  "remove location and camera details, and do not keep the photo.";

export const WORKING_PHOTO_CHECK_NOTE = "Check this matches your working before you submit.";

export const WORKING_PHOTO_MAX_BYTES = 10 * 1024 * 1024;

/** Marks a part of the photo the model could not read. */
export const UNREADABLE_NOTE = "Parts marked [?] could not be read. Replace them with what you wrote.";

/** Appends transcribed lines to what is already in the field, within its length limit. */
export function mergeWorking(existing: string, lines: readonly string[], maxLength: number): string {
  const added = lines.join("\n");
  const joined = existing.trim() === "" ? added : `${existing.replace(/\s+$/, "")}\n${added}`;
  return joined.slice(0, maxLength);
}

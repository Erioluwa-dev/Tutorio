/**
 * Wire format of the teach endpoint: newline-delimited JSON, one event per line.
 *  - `text`: new prose to append to what is on screen.
 *  - `discard`: forget everything shown so far (the reply failed validation); a `done` follows with the fallback saved.
 *  - `done`: the explanation is saved; reload the view.
 *  - `error`: nothing usable was saved; `message` is safe to show, `refresh` says the view is stale.
 * Prose is display-only: the saved, validated text is what the page renders once `done` arrives.
 */
export type TeachEvent =
  | { t: "text"; text: string }
  | { t: "discard" }
  | { t: "done" }
  | { t: "error"; message: string; refresh: boolean };

function isEvent(value: unknown): value is TeachEvent {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  switch (v.t) {
    case "text":
      return typeof v.text === "string";
    case "discard":
    case "done":
      return true;
    case "error":
      return typeof v.message === "string" && typeof v.refresh === "boolean";
    default:
      return false;
  }
}

/** Feeds decoded text of any chunking in; returns the complete events seen so far. Malformed lines are skipped. */
export function createEventParser(): (chunk: string) => TeachEvent[] {
  let buffer = "";
  return (chunk) => {
    buffer += chunk;
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    const events: TeachEvent[] = [];
    for (const line of lines) {
      if (line.trim() === "") continue;
      try {
        const parsed: unknown = JSON.parse(line);
        if (isEvent(parsed)) events.push(parsed);
      } catch {
        // A damaged line is dropped; the saved text is authoritative anyway.
      }
    }
    return events;
  };
}

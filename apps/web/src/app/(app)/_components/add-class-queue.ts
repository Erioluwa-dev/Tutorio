// The one-at-a-time sending of a class's files, kept free of React so its order and failure handling can be tested.

/** The result of one step, as the server actions return it. */
export type DropStep = { ok: true; duplicate: boolean; dropId: string | null } | { ok: false; error: string };

export type ItemStatus = "waiting" | "reading" | "done" | "duplicate" | "failed";

export interface QueueItem {
  key: string;
  label: string;
  /** A picture or file, or (when absent) pasted text. */
  file?: File;
  text?: string;
  /** The picture came from the clipboard, so the server also checks its bytes really are a picture. */
  pasted: boolean;
  status: ItemStatus;
  /** The reason, for a failed item. */
  message: string | null;
}

export interface DropSteps {
  addFile(dropId: string, form: FormData): Promise<DropStep>;
  addText(dropId: string, text: string): Promise<DropStep>;
}

export const STEP_FAILED = "That did not work. Check your connection and try again.";

/**
 * Sends the items strictly one after another (a parallel send would race for the class's places and the daily limit),
 * reporting each change. A failure never stops the rest: the student retries just the failed ones later.
 */
export async function runQueue(dropId: string, items: readonly QueueItem[], steps: DropSteps, onChange: (key: string, patch: Partial<QueueItem>) => void): Promise<void> {
  for (const item of items) {
    onChange(item.key, { status: "reading", message: null });
    try {
      let step: DropStep;
      if (item.file === undefined) {
        step = await steps.addText(dropId, item.text ?? "");
      } else {
        const form = new FormData();
        form.set("file", item.file);
        form.set("pasted", item.pasted ? "1" : "0");
        step = await steps.addFile(dropId, form);
      }
      onChange(item.key, step.ok ? { status: step.duplicate ? "duplicate" : "done", message: null } : { status: "failed", message: step.error });
    } catch {
      // The request itself failed (offline, server restarted), so there is no service message to show.
      onChange(item.key, { status: "failed", message: STEP_FAILED });
    }
  }
}

/** `YYYY-MM-DD` for the student's own day, which a server in another time zone cannot know. */
export function localToday(now: Date): string {
  const two = (n: number): string => String(n).padStart(2, "0");
  return `${String(now.getFullYear())}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
}

export function summary(items: readonly QueueItem[]): { total: number; finished: number; failed: number; running: boolean } {
  const finished = items.filter((i) => i.status === "done" || i.status === "duplicate").length;
  return { total: items.length, finished, failed: items.filter((i) => i.status === "failed").length, running: items.some((i) => i.status === "reading") };
}

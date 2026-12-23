// What a student sees of a job's run events (D-39): plain-language steps, never stage codes, model names or tool names.
// Pure and client-safe: it imports nothing from the server packages.

export type WireState = "pending" | "running" | "succeeded" | "failed" | "paused";

/** One `run` frame as it arrives over SSE: a stored job event with its dates as strings. */
export interface WireRunEvent {
  seq: number;
  runId: string;
  parentId: string | null;
  kind: "stage" | "step" | "tool";
  stage: string;
  state: WireState;
  counts: { done: number; total: number; passed?: number | undefined; failed?: number | undefined };
  startedAt: string;
  finishedAt: string | null;
}

export interface Limited {
  shortfall: number;
  nextAvailableAt: string | null;
}

export interface EndFrame {
  status: string;
  limited?: Limited | undefined;
}

export type Frame = { type: "run"; row: WireRunEvent } | { type: "end"; data: EndFrame };

export interface StepView {
  runId: string;
  stage: string;
  state: WireState;
  counts: WireRunEvent["counts"];
  children: StepView[];
}

export interface RunView {
  steps: StepView[];
  /** The highest event id seen; a reconnect resumes after it. */
  lastSeq: number;
  /** Set while every AI service is out of quota or money: the job waits and retries by itself. */
  paused: { retryAt: string } | null;
  providerFailed: boolean;
  limited: Limited | null;
  /** The job's final status once the stream has ended. */
  ended: string | null;
}

export const emptyRun = (): RunView => ({ steps: [], lastSeq: 0, paused: null, providerFailed: false, limited: null, ended: null });

export interface StageWords {
  title: string;
  /** What the step is doing while it runs. */
  doing: string;
  /** What it did once it finishes; `{n}` and `{total}` are filled from the counts. */
  done: string;
}

/** The one place a stage code becomes student wording. Add a code here when a pipeline starts emitting a new one. */
export const STAGE_WORDS: Readonly<Record<string, StageWords>> = {
  write_questions: { title: "Writing practice questions", doing: "Drafting questions for each idea", done: "Wrote {total} question{s}" },
  sandbox_run: { title: "Running the code examples", doing: "Running each example to see what it prints", done: "Ran {n} of {total} examples" },
  recompute: { title: "Recomputing every maths answer", doing: "Working each answer out again", done: "Recomputed every maths answer · {n} of {total}" },
  independent_solve: { title: "Checking every answer a second way", doing: "Solving each question again, separately", done: "Checked {n} of {total} answers" },
  notes: { title: "Writing your notes", doing: "Putting the notes together", done: "Notes ready" },
  notes_plan: { title: "Planning the notes", doing: "Choosing the headings and terms", done: "Notes planned" },
  notes_section: { title: "Writing the sections", doing: "Writing each section", done: "Wrote {n} of {total} sections" },
  notes_fallback: { title: "Writing the notes another way", doing: "One section needed a second go", done: "Finished the remaining sections" },
  pack_notes: { title: "Writing your revision notes", doing: "Putting the notes for this module together", done: "Revision notes ready" },
  pack_notes_skipped: { title: "Revision notes", doing: "Checking for notes", done: "Notes come with module files, so this step was skipped" },
  pack_quiz: { title: "Writing a practice quiz", doing: "Drafting questions from your file", done: "Wrote {total} practice question{s}" },
  pack_quiz_skipped: { title: "Practice quiz", doing: "Checking for quiz material", done: "No topics found for a quiz yet, so this step was skipped" },
  pack_flashcards: { title: "Making flashcards", doing: "Turning your file into cards", done: "Made {total} flashcard{s}" },
};

const GENERIC: StageWords = { title: "Working on your course", doing: "Still working", done: "Done" };

/** `{s}` makes the word before it plural unless the total is exactly one. */
const fill = (text: string, counts: WireRunEvent["counts"]): string =>
  text.replace("{total}", String(counts.total)).replace("{n}", String(counts.passed ?? counts.done)).replaceAll("{s}", counts.total === 1 ? "" : "s");

/** A step's title and one-line detail for its state. Unknown codes read generically; the code itself is never shown. */
export function describeStage(stage: string, state: WireState, counts: WireRunEvent["counts"]): { title: string; detail: string } {
  const words = STAGE_WORDS[stage] ?? GENERIC;
  if (state === "succeeded") return { title: words.title, detail: fill(words.done, counts) };
  if (state === "failed") return { title: words.title, detail: "This step did not finish. Nothing was lost." };
  if (state === "paused") return { title: words.title, detail: "Waiting to carry on" };
  return { title: words.title, detail: words.doing };
}

const MINUTE_MS = 60_000;

function place(steps: readonly StepView[], row: WireRunEvent): StepView[] {
  const view = (existing: StepView | undefined): StepView => ({ runId: row.runId, stage: row.stage, state: row.state, counts: row.counts, children: existing?.children ?? [] });
  const replace = (list: readonly StepView[]): StepView[] | null => {
    const at = list.findIndex((s) => s.runId === row.runId);
    return at < 0 ? null : list.map((s, i) => (i === at ? view(s) : s));
  };
  const top = replace(steps);
  if (top !== null) return top;
  if (row.parentId !== null) {
    const parentAt = steps.findIndex((s) => s.runId === row.parentId);
    if (parentAt >= 0) {
      return steps.map((s, i) => {
        if (i !== parentAt) return s;
        return { ...s, children: replace(s.children) ?? [...s.children, view(undefined)] };
      });
    }
  }
  // No parent seen (yet): show it at the top level rather than losing it.
  return [...steps, view(undefined)];
}

/** Folds one frame into the view. A row already seen (a replay after reconnecting) changes nothing. */
export function applyFrame(run: RunView, frame: Frame): RunView {
  if (frame.type === "end") return { ...run, ended: frame.data.status, limited: frame.data.limited ?? run.limited };
  const { row } = frame;
  if (row.seq <= run.lastSeq) return run;
  const base = { ...run, lastSeq: row.seq };
  if (row.stage === "credits") return { ...base, limited: { shortfall: row.counts.total, nextAvailableAt: run.limited?.nextAvailableAt ?? null } };
  if (row.stage === "provider") {
    if (row.state === "paused") return { ...base, paused: { retryAt: new Date(new Date(row.startedAt).getTime() + row.counts.total * MINUTE_MS).toISOString() }, providerFailed: false };
    if (row.state === "failed") return { ...base, paused: null, providerFailed: true };
    return { ...base, paused: null };
  }
  return { ...base, paused: null, steps: place(run.steps, row) };
}

/** "Tue, 3:15 PM" in the reader's own timezone; "later" when the time cannot be read. */
export function formatWhen(iso: string): string {
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? "later" : at.toLocaleString(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" });
}

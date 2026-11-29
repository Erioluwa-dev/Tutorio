"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { KeyStatusBadge } from "../../../../_backend/key-status-badge";
import { confirmPaperAction, deleteItemAction, editItemAction, mergeItemsAction, retryPaperAction, splitItemAction } from "../actions";

export interface ReviewItem {
  questionId: string;
  practiceId: string;
  number: string;
  stem: string | null;
  prompt: string;
  itemType: string;
  marks: number | null;
  options: { id: string; text: string }[];
  conceptIds: string[];
  needsTag: boolean;
  needsDiagram: boolean;
  diagramNote: string | null;
  keyStatus: "unkeyed" | "proposed" | "verified" | "disputed" | null;
  printedAnswer: string | null;
  confirmed: boolean;
  retired: boolean;
  merged: boolean;
}

const TYPES: [string, string][] = [
  ["mcq", "Multiple choice"],
  ["exact_value", "Exact value"],
  ["calculation", "Calculation"],
  ["short_answer", "Short answer"],
  ["essay", "Essay"],
  ["code", "Code"],
];

/** Reloads the page while the paper is still being read, so the review appears without a manual refresh. */
export function AutoRefresh({ active }: { active: boolean }) {
  const router = useRouter();
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => { router.refresh(); }, 3000);
    return () => { clearInterval(t); };
  }, [active, router]);
  return null;
}

type Result = { ok: true } | { ok: false; message: string };

function useAct() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  async function act(run: () => Promise<{ ok: boolean; message?: string }>): Promise<boolean> {
    setBusy(true);
    setMessage(null);
    try {
      const r = (await run()) as Result;
      if (!r.ok) setMessage(r.message);
      else router.refresh();
      return r.ok;
    } catch {
      setMessage("Network error. Please try again.");
      return false;
    } finally {
      setBusy(false);
    }
  }
  return { busy, message, act };
}

function Message({ text }: { text: string | null }) {
  return text === null ? null : (
    <p role="alert" className="error">
      {text}
    </p>
  );
}

export function RetryButton({ moduleId, paperId }: { moduleId: string; paperId: string }) {
  const { busy, message, act } = useAct();
  return (
    <div>
      <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void act(() => retryPaperAction(moduleId, paperId))}>
        {busy ? "Trying again..." : "Try again"}
      </button>
      <Message text={message} />
    </div>
  );
}

const STATUS_FILTERS = [
  ["verified", "Verified"],
  ["proposed", "Proposed"],
  ["unkeyed", "No answer"],
  ["disputed", "Disputed"],
] as const;
type PaperStatus = (typeof STATUS_FILTERS)[number][0];

export function PaperQuestions({
  moduleId, paperId, concepts, items, counts,
}: {
  moduleId: string;
  paperId: string;
  concepts: { id: string; name: string }[];
  items: ReviewItem[];
  counts: Record<PaperStatus, number> | null;
}) {
  const [filter, setFilter] = useState<PaperStatus | null>(null);
  const shown = filter === null || counts === null
    ? items
    : items.filter((item) => (item.keyStatus ?? "unkeyed") === filter);

  return (
    <div className="paper-question-list">
      {counts !== null && (
        <div className="paper-status-filters" role="group" aria-label="Filter questions by answer status">
          {STATUS_FILTERS.map(([status, label]) => (
            <button
              key={status}
              type="button"
              className={`paper-filter paper-filter-${status}`}
              aria-pressed={filter === status}
              onClick={() => { setFilter(filter === status ? null : status); }}
            >
              <span>{counts[status]}</span>
              <small>{label}</small>
            </button>
          ))}
        </div>
      )}
      {shown.length === 0 ? (
        <p role="status">{filter === null ? "There are no questions on this paper yet." : "No questions with this answer status."}</p>
      ) : (
        <ol className="plain paper-items" id="paper-items" data-testid="paper-items">
          {shown.map((item, index) => {
            const next = shown[index + 1];
            return (
              <ReviewItemCard
                key={item.questionId}
                moduleId={moduleId}
                paperId={paperId}
                item={item}
                concepts={concepts}
                nextId={!item.confirmed && next !== undefined && !next.confirmed ? next.questionId : null}
              />
            );
          })}
        </ol>
      )}
    </div>
  );
}

export function ConfirmPaperButton({ moduleId, paperId, disabledReason }: { moduleId: string; paperId: string; disabledReason: string | null }) {
  const { busy, message, act } = useAct();
  return (
    <div>
      {disabledReason !== null && <p className="muted">{disabledReason}</p>}
      <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void act(() => confirmPaperAction(moduleId, paperId))}>
        {busy ? "Confirming..." : "Confirm these questions"}
      </button>
      <Message text={message} />
    </div>
  );
}

export function ReviewItemCard({
  moduleId,
  paperId,
  item,
  concepts,
  nextId,
}: {
  moduleId: string;
  paperId: string;
  item: ReviewItem;
  concepts: { id: string; name: string }[];
  /** The next draft item, to join this one with. */
  nextId: string | null;
}) {
  const { busy, message, act } = useAct();
  const draft = !item.confirmed;
  const [prompt, setPrompt] = useState(item.prompt);
  const [number, setNumber] = useState(item.number);
  const [type, setType] = useState(item.itemType);
  const [marks, setMarks] = useState(item.marks === null ? "" : String(item.marks));
  const [concept, setConcept] = useState(item.conceptIds[0] ?? "");
  const [printed, setPrinted] = useState(item.printedAnswer ?? "");
  const [options, setOptions] = useState(item.options.map((o) => `${o.id}) ${o.text}`).join("\n"));
  const [split, setSplit] = useState({ n1: item.number, p1: item.prompt, n2: "", p2: "" });

  function parseOptions(): { id: string; text: string }[] {
    return options
      .split("\n")
      .map((l) => /^\s*\(?([a-hA-H])[).:]\s*(.+)$/.exec(l))
      .flatMap((m) => (m === null ? [] : [{ id: m[1] ?? "", text: m[2] ?? "" }]));
  }

  const save = (): Promise<boolean> =>
    act(() =>
      editItemAction(moduleId, paperId, {
        questionId: item.questionId,
        number,
        prompt,
        itemType: type,
        marks,
        options: type === "mcq" ? parseOptions() : [],
        ...(concept === "" ? {} : { conceptIds: [concept] }),
        ...(draft ? { printedAnswer: printed } : {}),
      }),
    );

  return (
    <li className="paper-question" data-testid="paper-item">
      <h3>
        Question {item.number} {item.marks !== null && <span className="muted">({item.marks} marks)</span>}
      </h3>
      <p>
        <KeyStatusBadge status={item.keyStatus} />
        {item.merged && <span className="muted"> · Matched to an existing question.</span>}
        {item.retired && <span className="muted"> · Retired</span>}
        {item.needsTag && <span role="status"> · Needs a topic</span>}
        {item.needsDiagram && <span className="muted"> · Needs a diagram{item.diagramNote === null ? "" : `: ${item.diagramNote}`}</span>}
      </p>
      {item.stem !== null && <blockquote>{item.stem}</blockquote>}
      <p style={{ whiteSpace: "pre-wrap" }}>{item.prompt}</p>
      {item.options.length > 0 && (
        <ul className="plain">
          {item.options.map((o) => (
            <li key={o.id}>
              {o.id}) {o.text}
            </li>
          ))}
        </ul>
      )}
      {item.confirmed && !item.retired && (
        <a className="btn btn-secondary btn-sm" href={`/semester/${moduleId}/papers/practice/${item.practiceId}`}>
          Practise
        </a>
      )}
      {!item.merged && !item.retired && (
        <details>
          <summary className="btn btn-quiet btn-sm">Edit</summary>
          <div className="stack">
            <label>
              Number
              <input value={number} onChange={(e) => { setNumber(e.target.value); }} disabled={busy} />
            </label>
            <label>
              Question
              <textarea rows={4} value={prompt} onChange={(e) => { setPrompt(e.target.value); }} disabled={busy} />
            </label>
            <label>
              Type
              <select value={type} onChange={(e) => { setType(e.target.value); }} disabled={busy}>
                {TYPES.map(([v, l]) => (
                  <option key={v} value={v}>
                    {l}
                  </option>
                ))}
              </select>
            </label>
            {type === "mcq" && (
              <label>
                Options, one per line (a) ...
                <textarea rows={4} value={options} onChange={(e) => { setOptions(e.target.value); }} disabled={busy} />
              </label>
            )}
            <label>
              Marks
              <input inputMode="decimal" value={marks} onChange={(e) => { setMarks(e.target.value); }} disabled={busy} />
            </label>
            <label>
              Topic
              <select value={concept} onChange={(e) => { setConcept(e.target.value); }} disabled={busy}>
                <option value="">Choose a topic</option>
                {concepts.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>
            {draft && (
              <label>
                Answer printed on the paper (optional)
                <input value={printed} onChange={(e) => { setPrinted(e.target.value); }} disabled={busy} />
              </label>
            )}
            <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void save()}>
              Save changes
            </button>
          </div>
        </details>
      )}
      {draft && (
        <>
          <details>
            <summary className="btn btn-quiet btn-sm">Split into two</summary>
            <div className="stack">
              <label>
                First number
                <input value={split.n1} onChange={(e) => { setSplit({ ...split, n1: e.target.value }); }} disabled={busy} />
              </label>
              <label>
                First part
                <textarea rows={3} value={split.p1} onChange={(e) => { setSplit({ ...split, p1: e.target.value }); }} disabled={busy} />
              </label>
              <label>
                Second number
                <input value={split.n2} onChange={(e) => { setSplit({ ...split, n2: e.target.value }); }} disabled={busy} />
              </label>
              <label>
                Second part
                <textarea rows={3} value={split.p2} onChange={(e) => { setSplit({ ...split, p2: e.target.value }); }} disabled={busy} />
              </label>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={busy}
                onClick={() => void act(() => splitItemAction(moduleId, paperId, { questionId: item.questionId, numbers: [split.n1, split.n2], prompts: [split.p1, split.p2] }))}
              >
                Split
              </button>
            </div>
          </details>
          {nextId !== null && (
            <button type="button" className="btn btn-quiet btn-sm" disabled={busy} onClick={() => void act(() => mergeItemsAction(moduleId, paperId, { questionIds: [item.questionId, nextId] }))}>
              Join with the next question
            </button>
          )}
        </>
      )}
      {!item.merged && (
        <button type="button" className="btn btn-quiet btn-sm" disabled={busy} onClick={() => void act(() => deleteItemAction(moduleId, paperId, { questionId: item.questionId }))}>
          Delete
        </button>
      )}
      <Message text={message} />
    </li>
  );
}

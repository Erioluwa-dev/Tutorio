"use client";

import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { saveMockAnswerAction, submitMockAction, toggleMockFlagAction } from "./actions";
import { MockCountdown } from "./countdown";

type Item = {
  position: number;
  marks: number;
  response: string | null;
  flagged: boolean;
  stem: string | null;
  prompt: string;
  answerType: string;
  options: { id: string; text: string }[] | null;
  unavailable: boolean;
};

export function MockLive({ moduleId, mockId, remainingMs, moduleCode, items, initialPosition }: {
  moduleId: string;
  mockId: string;
  remainingMs: number;
  moduleCode: string | null;
  items: Item[];
  initialPosition: number;
}) {
  const router = useRouter();
  const [position, setPosition] = useState(initialPosition);
  const [drafts, setDrafts] = useState(() => new Map(items.map((item) => [item.position, item.response ?? ""])));
  const persisted = useRef(new Map(drafts));
  const writes = useRef<Promise<unknown>>(Promise.resolve());
  const submitting = useRef(false);
  const [answered, setAnswered] = useState(() => new Set(items.filter((item) => item.response?.trim()).map((item) => item.position)));
  const [flags, setFlags] = useState(() => new Set(items.filter((item) => item.flagged).map((item) => item.position)));
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [expired, setExpired] = useState(remainingMs === 0);
  const [busy, startTransition] = useTransition();
  const item = items.find((row) => row.position === position);
  const draft = drafts.get(position) ?? "";

  const save = useCallback((at: number, value: string, announce = false) => {
    const task = writes.current.then(async () => {
      try {
        if (persisted.current.get(at) !== value) {
          const response = await saveMockAnswerAction(moduleId, mockId, at, value);
          if (!response.ok) {
            setError(response.message);
            return false;
          }
          persisted.current.set(at, value);
          setAnswered((current) => {
            const next = new Set(current);
            if (value.trim()) next.add(at);
            else next.delete(at);
            return next;
          });
        }
        setError("");
        if (announce) setMessage("Answer saved");
        return true;
      } catch {
        setError("We couldn’t save this answer. Check your connection and try again.");
        return false;
      }
    });
    writes.current = task;
    return task;
  }, [moduleId, mockId]);

  useEffect(() => {
    if (!item || item.unavailable || expired || busy) return;
    const timeout = window.setTimeout(() => {
      if (!submitting.current) void save(position, draft);
    }, 800);
    return () => { window.clearTimeout(timeout); };
  }, [item, expired, busy, position, draft, save]);

  const expire = useCallback(() => {
    setExpired(true);
    router.refresh();
  }, [router]);

  if (!item) return <p role="alert">No questions remain available.</p>;
  const locked = busy || expired;

  function changeDraft(value: string) {
    setDrafts((current) => new Map(current).set(position, value));
    setMessage("");
  }

  function go(next: number) {
    if (next === position || locked || submitting.current) return;
    startTransition(async () => {
      if (!item?.unavailable && !(await save(position, draft))) return;
      const url = new URL(window.location.href);
      url.searchParams.set("q", String(next));
      window.history.replaceState(null, "", url);
      setPosition(next);
      setMessage("");
      document.getElementById("question-title")?.focus();
    });
  }

  function flag() {
    const next = !flags.has(position);
    startTransition(async () => {
      const task = writes.current.then(async () => {
        try {
          const result = await toggleMockFlagAction(moduleId, mockId, position, next);
          if (!result.ok) {
            setError(result.message);
            return;
          }
          setFlags((current) => {
            const updated = new Set(current);
            if (next) updated.add(position);
            else updated.delete(position);
            return updated;
          });
          setError("");
        } catch {
          setError("We couldn’t update the flag. Try again.");
        }
      });
      writes.current = task;
      await task;
    });
  }

  function submit() {
    if (submitting.current) return;
    submitting.current = true;
    startTransition(async () => {
      try {
        // Queue the final answer for every available question after any pending saves.
        for (const row of items) {
          if (!row.unavailable && !(await save(row.position, drafts.get(row.position) ?? ""))) return;
        }
        const result = await submitMockAction(moduleId, mockId);
        if (result.ok) router.refresh();
        else setError(result.message);
      } catch {
        setError("We couldn’t submit your mock. Try again.");
      } finally {
        submitting.current = false;
      }
    });
  }

  return (
    <div className="mock-live">
      <header className="mock-live-head">
        <div>
          <h1>{moduleCode ? `${moduleCode} · Mock CBT` : "Mock CBT"}</h1>
          <p>No hints or tutor in exam mode</p>
        </div>
        <MockCountdown remainingMs={remainingMs} onExpire={expire} />
      </header>
      <section className="mock-question" aria-labelledby="question-title">
        <div className="mock-live-top">
          <p>Question {position} of {items.length} · {item.marks} {item.marks === 1 ? "mark" : "marks"}</p>
          {!item.unavailable && (
            <button className="btn btn-secondary" type="button" onClick={flag} aria-pressed={flags.has(position)} disabled={locked}>
              {flags.has(position) ? "Remove flag" : "Flag"}
            </button>
          )}
        </div>
        {item.stem && <p className="mock-stem">{item.stem}</p>}
        <h2 id="question-title" tabIndex={-1}>{item.prompt}</h2>
        {item.unavailable ? (
          <p role="status">This question is no longer available. Its answer will not be marked.</p>
        ) : item.answerType === "multiple_choice" && item.options ? (
          <fieldset>
            <legend>Select one answer</legend>
            {item.options.map((option) => (
              <label className="mock-option" key={option.id}>
                <input type="radio" name="mock-answer-choice" value={option.id} checked={draft === option.id} disabled={locked} onChange={() => { changeDraft(option.id); }} />
                <span><strong>{option.id}</strong> · {option.text}</span>
              </label>
            ))}
          </fieldset>
        ) : (
          <label htmlFor="mock-answer">
            Your answer
            <textarea id="mock-answer" className={item.answerType === "exact_value" ? "mock-answer" : "mock-answer mock-answer-long"} maxLength={4000} value={draft} disabled={locked} onChange={(event) => { changeDraft(event.target.value); }} />
          </label>
        )}
        {!item.unavailable && !expired && (
          <div className="mock-actions">
            <button className="btn btn-secondary" type="button" disabled={busy} onClick={() => void save(position, draft, true)}>Save answer</button>
            <span role="status">{message}</span>
          </div>
        )}
      </section>
      <nav className="mock-question-nav" aria-label="Question navigation">
        <button className="btn btn-secondary" type="button" disabled={position <= 1 || locked} onClick={() => { go(position - 1); }}>Previous</button>
        <button className="btn btn-primary" type="button" disabled={position >= items.length || locked} onClick={() => { go(position + 1); }}>Next</button>
      </nav>
      <p className="mock-summary">{answered.size} answered · {flags.size} flagged · {items.length - answered.size} to go</p>
      <nav aria-label="Jump to question" className="mock-grid">
        {items.map((row) => (
          <button
            key={row.position}
            type="button"
            aria-current={row.position === position ? "step" : undefined}
            aria-label={`Question ${String(row.position)}, ${answered.has(row.position) ? "answered" : "unanswered"}${flags.has(row.position) ? ", flagged" : ""}`}
            className={`btn btn-secondary${answered.has(row.position) ? " is-answered" : ""}${flags.has(row.position) ? " is-flagged" : ""}`}
            disabled={locked}
            onClick={() => { go(row.position); }}
          >{row.position}</button>
        ))}
      </nav>
      {error && <p className="mock-error" role="alert">{error}</p>}
      {expired ? (
        <p role="status">Time is up. Your saved answers are being submitted.</p>
      ) : (
        <button className="btn btn-secondary btn-block btn-lg" type="button" disabled={busy} onClick={submit}>Submit mock</button>
      )}
    </div>
  );
}

"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { saveMockAnswerAction, submitMockAction, toggleMockFlagAction } from "./actions";
import { MockCountdown } from "./countdown";

type Item = { position: number; marks: number; response: string | null; flagged: boolean; stem: string | null; prompt: string; answerType: string; options: { id: string; text: string }[] | null; unavailable: boolean };
export function MockLive({ moduleId, mockId, deadline, durationSec, items, initialPosition }: { moduleId: string; mockId: string; deadline: string; durationSec: number; items: Item[]; initialPosition: number }) {
  const router = useRouter();
  const [position, setPosition] = useState(initialPosition);
  const [drafts, setDrafts] = useState<Record<number, string>>(() => Object.fromEntries(items.map((item) => [item.position, item.response ?? ""])));
  const persisted = useRef<Record<number, string>>(Object.fromEntries(items.map((item) => [item.position, item.response ?? ""])));
  const writes = useRef<Promise<void>>(Promise.resolve());
  const submitting = useRef(false);
  const [saved, setSaved] = useState<Record<number, boolean>>(() => Object.fromEntries(items.map((item) => [item.position, Boolean(item.response?.trim())])));
  const [flags, setFlags] = useState<Record<number, boolean>>(() => Object.fromEntries(items.map((item) => [item.position, item.flagged])));
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [expired, setExpired] = useState(false);
  const [busy, startTransition] = useTransition();
  const item = items.find((row) => row.position === position) ?? items[0];
  useEffect(() => { router.replace(`?q=${position}`, { scroll: false }); }, [position, router]);
  useEffect(() => {
    const id = window.setInterval(() => {
      if (submitting.current) return;
      for (const row of items) {
        const draft = drafts[row.position] ?? "";
        if (draft !== (persisted.current[row.position] ?? "")) void save(row.position, draft, true);
      }
    }, 900);
    return () => window.clearInterval(id);
  }, [drafts, items]);
  function save(at: number, value: string, quiet = false): Promise<boolean> {
    if (!quiet) { setError(""); setMessage("Saving answer…"); }
    let result = false;
    const task = writes.current.then(async () => {
      if ((persisted.current[at] ?? "") === value) { result = true; return; }
      try {
        const response = await saveMockAnswerAction(moduleId, mockId, at, value);
        if (!response.ok) { setError(response.message); setMessage(""); return; }
        persisted.current[at] = value;
        setSaved((old) => ({ ...old, [at]: Boolean(value.trim()) }));
        if (!quiet) setMessage("Answer saved");
        result = true;
      } catch { setError("We couldn’t save this answer. Check your connection and try again."); setMessage(""); }
    });
    writes.current = task.then(() => undefined, () => undefined);
    return task.then(() => result);
  }
  function go(next: number) {
    const value = drafts[item.position] ?? "";
    startTransition(async () => { if (value !== (persisted.current[item.position] ?? "") && !(await save(item.position, value))) return; setPosition(next); setMessage(""); });
  }
  function flag() {
    const next = !flags[position];
    startTransition(() => {
      const task = writes.current.then(async () => {
        const result = await toggleMockFlagAction(moduleId, mockId, position, next);
        if (!result.ok) { setError(result.message); return; }
        setFlags((old) => ({ ...old, [position]: next })); setError("");
      });
      writes.current = task.then(() => undefined, () => undefined);
      return task;
    });
  }  function submit() {
    const dirty = items.filter((row) => (drafts[row.position] ?? "") !== (persisted.current[row.position] ?? ""));
    submitting.current = true;
    startTransition(async () => {
      for (const row of dirty) if (!(await save(row.position, drafts[row.position] ?? ""))) { submitting.current = false; return; }
      await writes.current;
      const result = await submitMockAction(moduleId, mockId);
      if (!result.ok) { submitting.current = false; setError(result.message); return; }
      router.refresh();
    });
  }
  if (!item) return <p role="alert">No questions remain available.</p>;
  const answeredCount = Object.values(saved).filter(Boolean).length;
  const remaining = Math.max(0, new Date(deadline).getTime() - Date.now());
  const elapsed = Math.max(0, durationSec - remaining / 1000);
  const mins = Math.floor(elapsed / 60);
  const durationMins = Math.ceil(durationSec / 60);
  return <main className="mock-live">
    <header className="mock-live-head"><div><p className="eyebrow">Timed mock exam</p><h1>Mock CBT</h1><p>No hints or tutor in exam mode</p></div><MockCountdown deadline={deadline} onExpire={() => { submitting.current = true; setExpired(true); }} /></header>
    <section className="mock-question" aria-labelledby="question-title">
      <div className="mock-live-top"><p>Question {position} of {items.length} · {item.marks} {item.marks === 1 ? "mark" : "marks"}</p>{!item.unavailable && <button className="btn btn-secondary" type="button" onClick={flag} aria-pressed={flags[position]} disabled={busy || expired}>{flags[position] ? "Remove flag" : "Flag"}</button>}</div>
      {item.stem && <p style={{ whiteSpace: "pre-wrap" }}>{item.stem}</p>}
      <h2 id="question-title">{item.prompt}</h2>
      {item.unavailable ? <p role="status">This question is no longer available. Your saved answer will not be marked.</p> : item.answerType === "multiple_choice" && item.options ? <fieldset><legend>Select one answer</legend>{item.options.map((option) => <label className="mock-option" key={option.id}><input type="radio" name={`answer-${position}`} value={option.id} checked={drafts[position] === option.id} disabled={busy || expired} onChange={() => setDrafts((old) => ({ ...old, [position]: option.id }))} /><span><strong>{option.id}</strong> · {option.text}</span></label>)}</fieldset> : <label htmlFor="mock-answer">Your answer<textarea id="mock-answer" className="mock-answer" maxLength={4000} disabled={busy || expired} value={drafts[position] ?? ""} onChange={(event) => setDrafts((old) => ({ ...old, [position]: event.target.value }))} /></label>}
      {!item.unavailable && !expired && <div className="mock-actions"><button className="btn btn-secondary" type="button" disabled={busy} onClick={() => void save(position, drafts[position] ?? "")}>Save answer</button><span role="status" aria-live="polite">{message}</span></div>}
      {error && <p className="mock-error" role="alert">{error}</p>}
    </section>
    <nav className="mock-question-nav" aria-label="Question navigation"><button className="btn btn-secondary" disabled={position <= 1 || busy || expired} onClick={() => go(position - 1)}>Previous</button><span>{answeredCount} answered · {Object.values(flags).filter(Boolean).length} flagged · {items.length - answeredCount} to go</span><button className="btn btn-primary" disabled={position >= items.length || busy || expired} onClick={() => go(position + 1)}>Next</button></nav>
    <nav aria-label="Jump to question" className="mock-grid">{items.map((row) => <button key={row.position} type="button" aria-current={row.position === position ? "step" : undefined} aria-label={`Question ${row.position}${saved[row.position] ? ", answered" : ", unanswered"}${flags[row.position] ? ", flagged" : ""}`} className={`btn btn-secondary${saved[row.position] ? " is-answered" : ""}${flags[row.position] ? " is-flagged" : ""}`} disabled={busy || expired} onClick={() => go(row.position)}>{row.position}</button>)}</nav>
    <p className="eyebrow">About {mins} min used of {durationMins} min · timer uses the server deadline</p>
    {error && <p className="mock-error" role="alert">{error}</p>}
    <button className="btn btn-secondary btn-block btn-lg" type="button" disabled={busy || expired} onClick={submit}>Submit mock</button>
    <p>Answers are saved as you move between questions. Results and feedback appear after submission.</p>
  </main>;
}

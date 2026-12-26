"use client";

import { useEffect, useId, useRef, useState, type ChangeEvent, type ClipboardEvent, type DragEvent, type SyntheticEvent } from "react";
import { pastedImageFile } from "@/lib/pasted-file";
import { localToday, runQueue, summary, STEP_FAILED, type DropStep, type DropSteps, type ItemStatus, type QueueItem } from "./add-class-queue";
import { openSheet, restoreFocus, sheetKey, type FocusTarget } from "./sheet-focus";
import "./report-sheet.css";
import "./add-class.css";

export interface AddClassActions extends DropSteps {
  create(title: string, takenOn: string): Promise<DropStep>;
}

const PICTURE_TYPES = "image/png,image/jpeg,image/webp,image/heic";
const STATUS_TEXT: Record<ItemStatus, string> = { waiting: "Waiting", reading: "Reading...", done: "Done", duplicate: "Already in this class", failed: "Failed" };

let counter = 0;
const nextKey = (): string => `item-${String((counter += 1))}`;

/**
 * "Add a class" as a bottom sheet (CD-003): a title, the day it was taught, any number of pictures (picked, dropped or
 * pasted) and notes pasted as text. The class is created first, then its files go one at a time with a line each, so a
 * failed picture can be tried again against the same class without losing the others. Pasted text is notes: it is
 * stored as plain text and never read as a course outline.
 */
export function AddClassSheet({ actions, today, maxFiles }: { actions: AddClassActions; today: string; maxFiles: number }) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const opener = useRef<FocusTarget | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const busy = useRef(false);
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [takenOn, setTakenOn] = useState(today);
  const [text, setText] = useState("");
  const [items, setItems] = useState<QueueItem[]>([]);
  const [dropId, setDropId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [over, setOver] = useState(false);
  const [working, setWorking] = useState(false);
  const [restore, setRestore] = useState(false);

  useEffect(() => {
    if (!restore) return;
    setRestore(false);
    restoreFocus(opener.current, null);
  }, [restore]);

  function show(): void {
    const el = dialog.current;
    if (el === null) return;
    // The student's own day, not the server's.
    if (dropId === null && title === "" && items.length === 0) setTakenOn(localToday(new Date()));
    opener.current = openSheet(el, triggerRef.current);
    setOpen(true);
  }

  const close = (): void => dialog.current?.close();

  function addPictures(files: readonly File[], pasted: boolean): void {
    const pictures = files.filter((f) => f.type.startsWith("image/"));
    const room = Math.max(0, maxFiles - items.length);
    const taken = pictures.slice(0, room);
    const skipped = files.length - taken.length;
    setItems((cur) => [...cur, ...taken.map((file): QueueItem => ({ key: nextKey(), label: file.name, file, pasted, status: "waiting", message: null }))]);
    const parts = [taken.length > 0 ? `${String(taken.length)} ${taken.length === 1 ? "picture" : "pictures"} added.` : "", skipped > 0 ? `${String(skipped)} skipped: only pictures fit, up to ${String(maxFiles)} in a class.` : ""];
    setNote(parts.filter((p) => p !== "").join(" "));
  }

  const onPick = (e: ChangeEvent<HTMLInputElement>): void => {
    addPictures([...(e.currentTarget.files ?? [])], false);
    // Cleared so choosing the same picture again still fires a change.
    e.currentTarget.value = "";
  };

  const onDrop = (e: DragEvent<HTMLDivElement>): void => {
    e.preventDefault();
    setOver(false);
    addPictures([...e.dataTransfer.files], false);
  };

  /** Only a copied picture is taken here; pasting words into the notes box below is left to the browser. */
  const onPaste = (e: ClipboardEvent<HTMLDivElement>): void => {
    const file = pastedImageFile([...e.clipboardData.items]);
    if (file === null) {
      setNote("Nothing pasted. Copy a PNG, JPEG or WebP picture first, or choose pictures.");
      return;
    }
    e.preventDefault();
    addPictures([file], true);
  };

  async function send(only: readonly string[] | null): Promise<void> {
    if (busy.current) return;
    busy.current = true;
    setWorking(true);
    setError(null);
    try {
      let target = dropId;
      let queue = items;
      if (only === null && text.trim() !== "") {
        // The notes become one more item, sent after the pictures.
        queue = [...items, { key: nextKey(), label: "Pasted notes", text, pasted: false, status: "waiting", message: null }];
        setItems(queue);
        setText("");
      }
      if (target === null) {
        const made = await actions.create(title, takenOn);
        if (!made.ok || made.dropId === null) {
          setError(made.ok ? STEP_FAILED : made.error);
          return;
        }
        target = made.dropId;
        setDropId(target);
      }
      const todo = queue.filter((i) => (only === null ? i.status === "waiting" || i.status === "failed" : only.includes(i.key)));
      await runQueue(target, todo, actions, (key, patch) => {
        setItems((cur) => cur.map((i) => (i.key === key ? { ...i, ...patch } : i)));
      });
    } catch {
      // Creating the class failed before any file was sent, so there is no service message to show.
      setError(STEP_FAILED);
    } finally {
      busy.current = false;
      setWorking(false);
    }
  }

  function onSubmit(e: SyntheticEvent<HTMLFormElement>): void {
    e.preventDefault();
    if (title.trim() === "") {
      setError("Give the class a title, for example the topic or the day.");
      return;
    }
    if (items.length === 0 && text.trim() === "") {
      setError("Add at least one picture or paste your notes.");
      return;
    }
    void send(null);
  }

  function reset(): void {
    if (working) return;
    setTitle("");
    setText("");
    setItems([]);
    setDropId(null);
    setError(null);
    setNote("");
  }

  const stats = summary(items);
  const allDone = dropId !== null && stats.total > 0 && stats.finished === stats.total;
  const progress = stats.running ? `Reading ${String(stats.finished + 1)} of ${String(stats.total)}.` : allDone ? `Class added. ${String(stats.finished)} of ${String(stats.total)} done.` : stats.failed > 0 ? `${String(stats.failed)} could not be added. Try them again below.` : note;
  const full = items.length >= maxFiles;

  return (
    <div className="report-sheet-root no-print">
      <button ref={triggerRef} type="button" className="btn btn-secondary btn-sm" aria-haspopup="dialog" onClick={show}>
        Add a class
      </button>
      <dialog
        ref={dialog}
        className="report-sheet add-class"
        aria-labelledby={`${id}-title`}
        onClose={() => {
          setOpen(false);
          setRestore(true);
          // A finished class starts the next one empty; an unfinished one is kept so nothing the student chose is lost.
          if (allDone) reset();
        }}
        onCancel={(e) => {
          e.preventDefault();
          close();
        }}
        onKeyDown={(e) => {
          if (dialog.current !== null && sheetKey(e.key, dialog.current)) e.preventDefault();
        }}
        onClick={(e) => {
          if (e.target === e.currentTarget) close();
        }}
      >
        <div className="report-sheet-body">
          <span className="report-sheet-handle" aria-hidden="true" />
          <div className="report-sheet-head">
            <h2 id={`${id}-title`}>Add a class</h2>
            <button type="button" className="icon-btn" aria-label="Close" onClick={close}>
              <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                <path d="M6 6l12 12" />
                <path d="M18 6 6 18" />
              </svg>
            </button>
          </div>
          <p className="report-sheet-intro">Pictures of the board or slides, or notes you copied. They stay private to you.</p>
          <form onSubmit={onSubmit} className="add-class-form" noValidate>
            <div className="field">
              <label htmlFor={`${id}-name`}>Title</label>
              <input id={`${id}-name`} name="title" type="text" maxLength={120} required autoComplete="off" value={title} disabled={dropId !== null} onChange={(e) => { setTitle(e.target.value); }} />
            </div>
            <div className="field">
              <label htmlFor={`${id}-date`}>Date taught</label>
              <input id={`${id}-date`} name="takenOn" type="date" required value={takenOn} disabled={dropId !== null} onChange={(e) => { setTakenOn(e.target.value); }} />
            </div>

            <div
              className={`add-class-zone${over ? " is-over" : ""}`}
              tabIndex={0}
              role="group"
              aria-label="Pictures: drop them here, paste a copied picture, or choose from your device"
              onPaste={onPaste}
              onDragOver={(e) => {
                e.preventDefault();
                setOver(true);
              }}
              onDragLeave={() => { setOver(false); }}
              onDrop={onDrop}
            >
              <p className="help">Drop pictures here, or click here and paste a copied picture (Ctrl+V, Cmd+V on a Mac).</p>
              <button type="button" className="btn btn-secondary" disabled={full || working} onClick={() => picker.current?.click()}>
                Choose pictures
              </button>
              <input ref={picker} className="sr-only" type="file" accept={PICTURE_TYPES} multiple tabIndex={-1} aria-hidden="true" onChange={onPick} />
            </div>

            <div className="field">
              <label htmlFor={`${id}-notes`}>Or paste your notes</label>
              <textarea id={`${id}-notes`} name="notes" rows={5} value={text} onChange={(e) => { setText(e.target.value); }} aria-describedby={`${id}-notes-help`} />
              <p id={`${id}-notes-help`} className="help">Copied text is kept as plain notes, for example from Granola or a document.</p>
            </div>

            {items.length > 0 && (
              <ul className="add-class-list" aria-label="Files in this class">
                {items.map((item) => (
                  <li key={item.key} className={`add-class-item is-${item.status}`}>
                    <span className="add-class-name">{item.label}</span>
                    <span className="add-class-state">{STATUS_TEXT[item.status]}</span>
                    {item.status === "failed" && (
                      <>
                        <span role="alert" className="error add-class-message">
                          {item.message}
                        </span>
                        <button type="button" className="btn btn-secondary btn-sm" disabled={working} onClick={() => void send([item.key])} aria-label={`Try ${item.label} again`}>
                          Try again
                        </button>
                      </>
                    )}
                    {item.status === "waiting" && dropId === null && (
                      <button type="button" className="btn btn-quiet btn-sm" disabled={working} aria-label={`Remove ${item.label}`} onClick={() => { setItems((cur) => cur.filter((i) => i.key !== item.key)); }}>
                        Remove
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}

            <p role="status" aria-live="polite" className="help add-class-progress">
              {progress}
            </p>
            {error !== null && (
              <p role="alert" className="error">
                {error}
              </p>
            )}
            <div className="add-class-actions">
              {allDone ? (
                <button type="button" className="btn btn-primary" onClick={close}>
                  Done
                </button>
              ) : (
                <button type="submit" className="btn btn-primary" disabled={working}>
                  {working ? "Adding..." : dropId === null ? "Add class" : "Add the rest"}
                </button>
              )}
              <button type="button" className="btn btn-quiet" onClick={close}>
                {open && dropId !== null && !allDone ? "Close" : "Cancel"}
              </button>
            </div>
          </form>
        </div>
      </dialog>
    </div>
  );
}

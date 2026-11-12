"use client";

import Link from "next/link";
import { useState } from "react";
import { RichText } from "../(app)/_components/rich-text";

export interface MiniCheckItem {
  id: string;
  conceptName: string;
  prompt: string;
  options: { id: string; text: string }[];
  answer: string;
}

/** Option id chosen per question, or DONT_KNOW. */
type Picked = Record<string, string>;

const DONT_KNOW = "dont-know";

/**
 * Three real questions from the recursion course, checked in the browser: no account, no model calls. It ends the way
 * the real starting check does, by naming where this learner would begin and what they would skip.
 */
export function MiniCheck({ items, afterAll }: { items: readonly MiniCheckItem[]; afterAll: string }) {
  const [index, setIndex] = useState(0);
  const [picked, setPicked] = useState<Picked>({});
  const [choice, setChoice] = useState<string>("");
  const done = index >= items.length;
  const current = items[index];

  function answer(value: string) {
    if (current === undefined) return;
    setPicked((p) => ({ ...p, [current.id]: value }));
    setChoice("");
    setIndex((i) => i + 1);
  }

  if (done) {
    const firstMiss = items.findIndex((it) => picked[it.id] !== it.answer);
    const skipped = firstMiss === -1 ? items.length : firstMiss;
    const start = firstMiss === -1 ? afterAll : (items[firstMiss]?.conceptName ?? afterAll);
    return (
      <div className="lp-check-result" role="status" aria-live="polite">
        <p className="lp-kicker">Your starting point</p>
        <h3>
          You would start at <em>{start}</em>
          {skipped > 0 ? `, skipping ${String(skipped)} ${skipped === 1 ? "concept" : "concepts"}.` : "."}
        </h3>
        <ol className="lp-check-trail">
          {items.map((it) => {
            const ok = picked[it.id] === it.answer;
            return (
              <li key={it.id} className={ok ? "ok" : "miss"}>
                <span aria-hidden="true">{ok ? "✓" : "○"}</span> {it.conceptName}: {ok ? "already solid" : picked[it.id] === DONT_KNOW ? "you said you didn't know, so we'd teach it" : "we'd teach this first"}
              </li>
            );
          })}
        </ol>
        <p className="lp-muted">
          The real check adapts as you answer and covers the whole course. Nothing you already know gets taught twice.
        </p>
        <div className="lp-cta-row">
          <Link href="/sign-up" className="lp-btn lp-btn-primary">
            Start the full check, free
          </Link>
          <button
            type="button"
            className="lp-btn lp-btn-ghost"
            onClick={() => {
              setIndex(0);
              setPicked({});
            }}
          >
            Try again
          </button>
        </div>
      </div>
    );
  }

  if (current === undefined) return null;
  return (
    <form
      className="lp-check-q"
      onSubmit={(e) => {
        e.preventDefault();
        if (choice !== "") answer(choice);
      }}
    >
      <p className="lp-kicker">
        Question {index + 1} of {items.length} · {current.conceptName}
      </p>
      <RichText text={current.prompt} />
      <fieldset>
        <legend className="sr-only">Choose one answer</legend>
        {current.options.map((o) => (
          <label key={o.id} className="lp-option">
            <input
              type="radio"
              name={`mini-${current.id}`}
              value={o.id}
              checked={choice === o.id}
              onChange={() => {
                setChoice(o.id);
              }}
            />
            <span>{o.text}</span>
          </label>
        ))}
      </fieldset>
      <div className="lp-cta-row">
        <button type="submit" className="lp-btn lp-btn-primary" disabled={choice === ""}>
          Check
        </button>
        <button
          type="button"
          className="lp-btn lp-btn-ghost"
          onClick={() => {
            answer(DONT_KNOW);
          }}
        >
          I don&apos;t know
        </button>
      </div>
      <p className="lp-muted">No sign-up. Answers stay in your browser.</p>
    </form>
  );
}

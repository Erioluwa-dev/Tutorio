"use client";

import { useActionState, useEffect, useRef, useState, useTransition } from "react";
import { DOMAIN_HINT_LABELS, DOMAIN_HINTS, normalizeTopic } from "@tutorio/core";
import { finishCourseAction, startCourseAction } from "@/app/actions";
import { GOAL_LABELS, initialFormState, LEVEL_LABELS, type CourseFailure, type FormState } from "@/lib/learning-actions";
import type { Outline } from "@/lib/outline-parse";
import { GeneratingScreen } from "./generating-screen";
import { OutlinePaste } from "./outline-paste";

const CONFIDENCE = [
  { value: "low", label: "Low", hint: "I'm new to this" },
  { value: "medium", label: "Medium", hint: "I know some of it" },
  { value: "high", label: "High", hint: "I mostly know it" },
] as const;

const isAuthored = (topic: string): boolean => normalizeTopic(topic) === "recursion";

function formatReset(iso: string): string {
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? "later today" : at.toLocaleString(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" });
}

export function FailurePanel({ failure, onPick, onRecursion }: { failure: CourseFailure; onPick: (topic: string) => void; onRecursion: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.focus();
  }, [failure]);
  const heading = { refused: "We can't build that one yet", limited: "You've reached today's limit", failed: "We couldn't finish your course", generic: "Something went wrong" }[failure.kind];
  return (
    <div ref={ref} tabIndex={-1} role="alert" className={`panel ${failure.kind === "refused" ? "warn" : "danger"}`} aria-labelledby="failure-heading">
      <h2 id="failure-heading">{heading}</h2>
      <p>{failure.message}</p>
      {failure.kind === "refused" && failure.suggestions !== undefined && (
        <>
          <p>
            <strong>Closest topics we can teach:</strong>
          </p>
          <ul className="chips">
            {failure.suggestions.map((t) => (
              <li key={t}>
                <button type="button" className="secondary small" onClick={() => { onPick(t); }}>
                  {t}
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      {failure.kind === "limited" && (
        <>
          <p>
            {failure.resetsAt === undefined
              ? "You can try a new topic again within 24 hours."
              : `You can build another new course after ${formatReset(failure.resetsAt)}.`}{" "}
            Courses you already built keep working, and the recursion course is always open.
          </p>
          <button type="button" className="secondary small" onClick={onRecursion}>
            Use the recursion course instead
          </button>
        </>
      )}
      {failure.kind === "failed" && <p>Nothing was lost. You can try again now, or rephrase the topic first.</p>}
    </div>
  );
}

/** `initialState` is only for tests: it lets a render start from a form that already has a job. */
export function StartCourseForm({ compact = false, initialState = initialFormState }: { compact?: boolean; initialState?: FormState }) {
  const [state, action, pending] = useActionState(startCourseAction, initialState);
  // How the build job went, once asked (only for the job on screen; a new job starts from the new `state`).
  const [finished, setFinished] = useState<FormState | null>(null);
  const [, startTransition] = useTransition();
  const finishing = useRef<string | null>(null);
  const [topic, setTopic] = useState("");
  const [goal, setGoal] = useState("class");
  const [level, setLevel] = useState("beginner");
  const [confidence, setConfidence] = useState("");
  const [targetDate, setTargetDate] = useState("");
  const [domainHint, setDomainHint] = useState("");
  const [outline, setOutline] = useState<Outline | null>(null);
  const today = new Date().toISOString().slice(0, 10);
  const jobId = state.jobId ?? null;
  const shown = finished !== null && finished.jobId === jobId ? finished : state;
  // A new topic's course is built by a job; the page follows its steps until it ends, then asks how it went.
  const building = jobId !== null && shown.finished !== true;
  const failure = shown.failure ?? (shown.error === null ? null : { kind: "generic" as const, message: shown.error });
  const authored = isAuthored(topic);

  /** The stream ended: open the session (the action redirects) or learn why there is no course. Once per job. */
  function onEnd(): void {
    if (jobId === null || finishing.current === jobId) return;
    finishing.current = jobId;
    startTransition(async () => {
      try {
        setFinished(await finishCourseAction(jobId));
      } catch {
        // Not a redirect (Next handles those itself): the request itself failed, so say so and let the student retry.
        setFinished({ error: "We couldn't open your course. Please check your connection and try again.", jobId, finished: true });
      }
    });
  }

  return (
    <>
      {(pending || building) && <GeneratingScreen topic={topic} authored={authored} {...(building && { jobId, onEnd })} />}
      <form action={action} hidden={pending || building} aria-describedby={failure ? "failure-heading" : undefined} >
        {failure !== null && (
          <FailurePanel
            failure={failure}
            onPick={(t) => {
              setTopic(t);
              document.getElementById("topic")?.focus();
            }}
            onRecursion={() => {
              setTopic("recursion");
              setDomainHint("programming");
            }}
          />
        )}

        {!compact && (
          <div className="panel">
            <p>
              <strong>Want to start right away?</strong> Recursion has a hand-written course that opens in seconds.
            </p>
            <button
              type="button"
              className="secondary small"
              onClick={() => {
                setTopic("recursion");
                setDomainHint("programming");
              }}
            >
              Use the recursion course
            </button>
          </div>
        )}

        <div className="field">
          <label htmlFor="topic">What do you want to learn?</label>
          <input
            id="topic"
            name="topic"
            type="text"
            required
            minLength={2}
            maxLength={200}
            value={topic}
            onChange={(e) => {
              setTopic(e.target.value);
            }}
            placeholder="For example: Python for loops, Newton's second law, solving linear equations"
            aria-describedby="topic-help"
          />
          <p id="topic-help" className="help">
            {authored
              ? "Recursion has a hand-written course, so there is no waiting."
              : "Programming, maths, physics and chemistry for now. A topic we have not built before takes about a minute to prepare."}
          </p>
        </div>

        <OutlinePaste onConfirm={setOutline} />
        {/* Only the confirmed outline is sent. The server parses and checks it again; this field is not trusted. */}
        {outline !== null && <input type="hidden" name="outline" value={JSON.stringify(outline)} />}
        {outline !== null && (
          <div className="field" role="group" aria-labelledby="outline-start-label">
            <p id="outline-start-label">
              <strong>Which module do you want to start with?</strong>
            </p>
            <ul className="chips">
              {outline.modules.map((m, i) => (
                <li key={`${String(i)}-${m.title}`}>
                  <button
                    type="button"
                    className="secondary small"
                    onClick={() => {
                      setTopic(m.title);
                      document.getElementById("topic")?.focus();
                    }}
                  >
                    {m.title}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}

        <div className="field">
          <label htmlFor="domainHint">What kind of subject is it? (optional)</label>
          <select
            id="domainHint"
            name="domainHint"
            value={domainHint}
            onChange={(e) => {
              setDomainHint(e.target.value);
            }}
            aria-describedby="domain-help"
          >
            <option value="">Not sure</option>
            {DOMAIN_HINTS.map((d) => (
              <option key={d} value={d}>
                {DOMAIN_HINT_LABELS[d]}
              </option>
            ))}
          </select>
          <p id="domain-help" className="help">
            Helps us suggest the nearest topic if we cannot build the one you typed.
          </p>
        </div>

        <div className="field">
          <label htmlFor="goal">Why are you learning it?</label>
          <select
            id="goal"
            name="goal"
            required
            value={goal}
            onChange={(e) => {
              setGoal(e.target.value);
            }}
          >
            {Object.entries(GOAL_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </div>

        <div className="field">
          <label htmlFor="level">Your level</label>
          <select
            id="level"
            name="level"
            required
            value={level}
            onChange={(e) => {
              setLevel(e.target.value);
            }}
          >
            {Object.entries(LEVEL_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </div>

        <fieldset>
          <legend>How confident are you with this topic right now?</legend>
          <div className="choices-row">
            {CONFIDENCE.map((c) => (
              <label key={c.value} className="choice">
                <input
                  type="radio"
                  name="selfReportedConfidence"
                  value={c.value}
                  required
                  checked={confidence === c.value}
                  onChange={() => {
                    setConfidence(c.value);
                  }}
                />
                <span>
                  {c.label} <span className="muted">({c.hint})</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>

        <div className="field">
          <label htmlFor="targetDate">Target date (optional)</label>
          <input
            id="targetDate"
            name="targetDate"
            type="date"
            min={today}
            value={targetDate}
            onChange={(e) => {
              setTargetDate(e.target.value);
            }}
            aria-describedby="date-help"
          />
          <p id="date-help" className="help">
            An exam or deadline, if you have one. We keep it with your course so you can see how many days are left.
          </p>
        </div>

        <section className="panel" aria-labelledby="next-heading">
          <h2 id="next-heading">What happens next</h2>
          <ol>
            <li>{authored ? "Your course opens in a few seconds." : "We prepare your course (about a minute for a new topic)."}</li>
            <li>A short check, about 5 minutes, shows where to start. Not knowing an answer is fine.</li>
            <li>A lesson on what is missing, then practice with hints available.</li>
          </ol>
        </section>

        <button type="submit" disabled={pending}>
          {failure?.kind === "failed" ? "Try again" : "Start learning"}
        </button>
      </form>
    </>
  );
}

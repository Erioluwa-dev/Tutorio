"use client";

import { useEffect, useState } from "react";
import { JobRunSteps } from "./run-steps";

const STEPS = [
  { from: 0, label: "Planning the concepts", detail: "Working out which ideas lead to your topic, and in what order." },
  { from: 8, label: "Writing practice questions", detail: "Drafting questions for each idea, including ones in new situations." },
  { from: 30, label: "Checking every answer", detail: "Recomputing answers and having a second check, so a wrong key does not reach you." },
  { from: 50, label: "Getting your first check ready", detail: "Almost there. Putting the short starting check together." },
] as const;

/**
 * The wait while a new course is built (about a minute). The steps are an honest outline of the work, advanced by
 * elapsed time; the server does not report progress, so nothing here claims a percentage. With a `jobId` (a job whose
 * events the server records, A-001) it shows the job's real steps instead, live, and tells `onEnd` once the job has ended.
 */
export function GeneratingScreen({ topic, authored, jobId, onEnd }: { topic: string; authored: boolean; jobId?: string; onEnd?: (status: string) => void }) {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => {
      setSeconds((s) => s + 1);
    }, 1000);
    return () => {
      clearInterval(timer);
    };
  }, []);

  if (authored) {
    return (
      <section className="generating" aria-labelledby="generating-heading">
        <div className="spinner" aria-hidden="true" />
        <h2 id="generating-heading">Opening the recursion course</h2>
        <p role="status">Getting your short starting check ready. This takes a few seconds.</p>
      </section>
    );
  }

  if (jobId !== undefined) {
    return (
      <section className="generating" aria-labelledby="generating-heading">
        <h2 id="generating-heading">Building your course</h2>
        <p>
          <strong>{topic.trim()}</strong>
        </p>
        <JobRunSteps key={jobId} jobId={jobId} {...(onEnd !== undefined && { onEnd })} />
        <p className="muted">Please keep this page open; you will go straight to your first check when it is ready.</p>
      </section>
    );
  }

  const current = STEPS.reduce((acc, step, i) => (seconds >= step.from ? i : acc), 0);
  const step = STEPS[current] ?? STEPS[0];
  return (
    <section className="generating" aria-labelledby="generating-heading">
      <div className="spinner" aria-hidden="true" />
      <h2 id="generating-heading">Building your course</h2>
      <p>
        <strong>{topic.trim()}</strong>
      </p>
      <p role="status" aria-live="polite">
        {step.label}. {step.detail}
      </p>
      <ol className="steps-list" aria-label="Course building steps">
        {STEPS.map((s, i) => (
          <li key={s.label} className={i < current ? "done" : undefined} aria-current={i === current ? "step" : undefined}>
            {i < current ? "Done: " : ""}
            {s.label}
          </li>
        ))}
      </ol>
      <p className="muted">This usually takes about a minute. Please keep this page open; you will go straight to your first check when it is ready.</p>
    </section>
  );
}

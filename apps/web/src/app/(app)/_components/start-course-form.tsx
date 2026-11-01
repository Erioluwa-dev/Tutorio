"use client";

import { useActionState } from "react";
import { startCourseAction } from "@/app/actions";
import { GOAL_LABELS, initialFormState, LEVEL_LABELS } from "@/lib/learning-actions";

export function StartCourseForm() {
  const [state, action, pending] = useActionState(startCourseAction, initialFormState);
  return (
    <form action={action} aria-describedby={state.error ? "start-error" : undefined}>
      <div className="field">
        <label htmlFor="topic">What do you want to learn?</label>
        <input
          id="topic"
          name="topic"
          type="text"
          required
          minLength={2}
          maxLength={200}
          placeholder="For example: recursion, Newton's second law, solving linear equations"
          aria-describedby="topic-help"
        />
        <p id="topic-help" className="help">
          Programming, maths, physics and chemistry topics for now. Recursion has a hand-written course; other topics get a course built for you.
        </p>
      </div>
      <div className="field">
        <label htmlFor="goal">Why are you learning it?</label>
        <select id="goal" name="goal" required defaultValue="class">
          {Object.entries(GOAL_LABELS).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </div>
      <div className="field">
        <label htmlFor="level">Your level</label>
        <select id="level" name="level" required defaultValue="beginner">
          {Object.entries(LEVEL_LABELS).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </div>
      <fieldset className="segmented">
        <legend>How confident are you with this topic right now?</legend>
        {(["low", "medium", "high"] as const).map((level) => (
          <label key={level} className="choice">
            <input type="radio" name="selfReportedConfidence" value={level} required />
            {level[0]?.toUpperCase()}
            {level.slice(1)}
          </label>
        ))}
      </fieldset>
      <div className="field">
        <label htmlFor="targetDate">Target date (optional)</label>
        <input id="targetDate" name="targetDate" type="date" />
      </div>
      {state.error && (
        <p id="start-error" role="alert" className="error">
          {state.error}
        </p>
      )}
      <div aria-live="polite">
        {pending ? (
          <div role="status" className="generating">
            <span className="generating-bar" aria-hidden="true" />
            <p><strong>Building your course.</strong></p>
            <p className="muted small">
              Mapping the concepts, writing questions and checking every answer key. Keep this page open; you
              will go straight to your first check when it is ready.
            </p>
          </div>
        ) : (
          <p className="muted small">Building a new course usually takes under a minute.</p>
        )}
      </div>
      <button type="submit" className="wide" disabled={pending}>
        {pending ? "Building…" : "Start learning →"}
      </button>
    </form>
  );
}

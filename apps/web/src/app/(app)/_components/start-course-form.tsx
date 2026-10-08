"use client";

import { useActionState } from "react";
import { startCourseAction } from "@/app/actions";
import { initialFormState, TOPICS } from "@/lib/learning-actions";

export function StartCourseForm() {
  const [state, action, pending] = useActionState(startCourseAction, initialFormState);
  return (
    <form action={action} aria-describedby={state.error ? "start-error" : undefined}>
      <div className="field">
        <label htmlFor="topic">Topic</label>
        <select id="topic" name="topic" required defaultValue="recursion">
          {TOPICS.map((t) => (
            <option key={t.slug} value={t.slug}>
              {t.label}
            </option>
          ))}
        </select>
      </div>
      <fieldset>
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
        <label htmlFor="level">Your level (optional)</label>
        <input id="level" name="level" type="text" maxLength={100} placeholder="For example: first-year student" />
      </div>
      <div className="field">
        <label htmlFor="targetDate">Target date (optional)</label>
        <input id="targetDate" name="targetDate" type="date" />
      </div>
      {state.error && (
        <p id="start-error" role="alert" className="error">
          {state.error}
        </p>
      )}
      <button type="submit" disabled={pending}>
        {pending ? "Starting..." : "Start learning recursion"}
      </button>
    </form>
  );
}

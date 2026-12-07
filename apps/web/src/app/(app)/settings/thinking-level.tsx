"use client";

import { useActionState, useState } from "react";
import { setThinkingLevelAction } from "@/app/actions";
import { initialFormState } from "@/lib/learning-actions";

export type ThinkingLevel = "low" | "auto" | "high";

const LEVELS: readonly { value: ThinkingLevel; label: string; help: string }[] = [
  { value: "low", label: "Low", help: "Quicker and lighter. Uses the fewest credits. Good for easy topics and quick questions." },
  { value: "auto", label: "Auto", help: "We choose for each task. The best everyday choice." },
  { value: "high", label: "High", help: "Slower and more thorough on hard topics. Uses more credits." },
];

/**
 * How hard the tutor thinks while it builds your courses and notes (D-39): a radio group, so arrow keys, the group name and
 * each choice's explanation reach screen readers without any custom script. Saves as soon as a choice is made.
 */
export function ThinkingLevelRow({ level }: { level: ThinkingLevel }) {
  const [state, action, pending] = useActionState(setThinkingLevelAction, initialFormState);
  const [chosen, setChosen] = useState<ThinkingLevel>(level);
  return (
    <form action={action} className="me-setting-body thinking">
      <fieldset aria-describedby="thinking-note" disabled={pending}>
        <legend>How hard should the tutor think?</legend>
        <div className="thinking-options">
          {LEVELS.map((l) => (
            <div key={l.value} className="thinking-option">
              <label className="choice" htmlFor={`thinking-${l.value}`}>
                <input
                  id={`thinking-${l.value}`}
                  type="radio"
                  name="level"
                  value={l.value}
                  checked={chosen === l.value}
                  aria-describedby={`thinking-${l.value}-help`}
                  onChange={(e) => {
                    setChosen(l.value);
                    e.currentTarget.form?.requestSubmit();
                  }}
                />
                <span>{l.label}</span>
              </label>
              <p id={`thinking-${l.value}-help`} className="help">
                {l.help}
              </p>
            </div>
          ))}
        </div>
      </fieldset>
      <p id="thinking-note" className="help">
        Checking your answers is the same on every level.
      </p>
      {state.error !== null && (
        <p role="alert" className="error">
          {state.error}
        </p>
      )}
      <p role="status" className="help">
        {pending ? "Saving…" : ""}
      </p>
    </form>
  );
}

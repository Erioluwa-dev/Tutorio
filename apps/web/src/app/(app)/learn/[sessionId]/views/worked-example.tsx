"use client";

import { useId, useState } from "react";
import type { WorkedExampleView } from "@tutorio/learning";
import { RichText } from "../../../_components/rich-text";

/**
 * Faded worked example (R-010): study a full solution, then finish a similar one yourself and compare. The learner's
 * last step stays on this screen; it is a self-check, never graded and never evidence.
 */
export function WorkedExample({ worked }: { worked: WorkedExampleView }) {
  const [attempt, setAttempt] = useState("");
  const [revealed, setRevealed] = useState(false);
  const id = useId();
  const { example, completion } = worked;
  return (
    <>
      <section className="stage-card worked" aria-labelledby={`${id}-ex`}>
        <p className="eyebrow">Step 1 of 2 · Study</p>
        <h3 id={`${id}-ex`}>A worked example</h3>
        <RichText text={example.problem} />
        <ol className="worked-steps">
          {example.steps.map((s, i) => (
            <li key={i}>
              <RichText text={s} />
            </li>
          ))}
        </ol>
      </section>

      <section className="stage-card worked" aria-labelledby={`${id}-done`}>
        <p className="eyebrow">Step 2 of 2 · Your turn</p>
        <h3 id={`${id}-done`}>Finish this one</h3>
        <RichText text={completion.problem} />
        <ol className="worked-steps">
          {completion.shownSteps.map((s, i) => (
            <li key={i}>
              <RichText text={s} />
            </li>
          ))}
          <li className="worked-blank">
            <label htmlFor={`${id}-last`}>Write the last step</label>
            <textarea
              id={`${id}-last`}
              rows={2}
              value={attempt}
              onChange={(e) => {
                setAttempt(e.target.value);
              }}
              disabled={revealed}
            />
          </li>
        </ol>
        {revealed ? (
          <div className="panel ok" role="status">
            <p>
              <strong>The last step:</strong>
            </p>
            <RichText text={completion.finalStep} />
            <p className="help">Does yours do the same thing? Different wording is fine; the idea is what counts. This check is just for you and does not affect your progress.</p>
          </div>
        ) : (
          <div className="actions">
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => {
                setRevealed(true);
              }}
            >
              {attempt.trim() === "" ? "Show me the last step" : "Compare with the last step"}
            </button>
          </div>
        )}
      </section>
    </>
  );
}

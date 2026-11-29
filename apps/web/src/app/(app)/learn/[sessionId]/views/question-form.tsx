"use client";

import { useActionState, useState } from "react";
import type { QuestionView } from "@tutorio/learning";
import { requestHintAction, submitAnswerAction } from "@/app/actions";
import { initialFormState } from "@/lib/learning-actions";
import { RichText } from "../../../_components/rich-text";
import { VoiceInputButton } from "../../../_components/voice-input-button";
import { CodeEditor } from "./code-editor";
import { ReportQuestion } from "./report-question";
import { WorkingField } from "./working-field";
import { HINT_COSTS, HINT_LABELS } from "./hint-text";

interface Hint {
  level: number;
  text: string;
}

const CONFIDENCE = [
  { value: "low", label: "Guessing" },
  { value: "medium", label: "Fairly sure" },
  { value: "high", label: "Certain" },
] as const;

/** What kind of answer the question takes: the one chip a question can show today. */
const ANSWER_KIND: Record<QuestionView["answerType"], string> = {
  multiple_choice: "Multiple choice",
  exact_value: "Short answer",
  free_text: "Written answer",
  code: "Code",
};

const ANSWER_HELP: Record<QuestionView["answerType"], string> = {
  multiple_choice: "Pick the one answer you think is best.",
  exact_value: "Type just the value. Add a unit only if the question asks for one.",
  free_text: "Answer in your own words, in a few sentences. Explaining why counts.",
  code: "Write a Python program. Its printed output is checked against the expected output.",
};

export function Hints({ sessionId, question }: { sessionId: string; question: QuestionView }) {
  const [hints, setHints] = useState<Hint[]>(question.hints);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const used = hints.reduce((max, h) => Math.max(max, h.level), question.hintLevelUsed);
  const nextLevel = used + 1;
  const max = question.maxHintLevel;
  const exhausted = nextLevel > max;
  const review = max < 5;

  async function request(confirmFullSolution: boolean) {
    setBusy(true);
    setError(null);
    try {
      const result = await requestHintAction(sessionId, question.id, confirmFullSolution);
      if (result.ok) {
        setHints((prev) => [...prev, result.value]);
        setConfirming(false);
      } else {
        setError(result.message);
      }
    } catch {
      setError("Network error. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  function onHintClick() {
    // The last level reveals the whole solution, so it needs an explicit second click.
    if (nextLevel === 5) setConfirming(true);
    else void request(false);
  }

  return (
    <section aria-labelledby="hints-heading" className="panel hints" id="hints">
      <h2 id="hints-heading">Hints</h2>
      <p className="help">
        {used} of {max} used
      </p>
      <ol className="ladder" aria-label="What each hint gives and what it costs">
        {Array.from({ length: max }, (_, i) => {
          const level = i + 1;
          const state = level <= used ? "used" : level === nextLevel ? "next" : "";
          const classes = [state, level === 5 ? "costly" : ""].join(" ").trim() || undefined;
          // The next rung is the hint button itself, so its cost is on the button. Later rungs unlock in order.
          if (level === nextLevel && !confirming) {
            return (
              <li key={level} className={classes}>
                <button type="button" className="btn btn-secondary btn-block rung-btn" onClick={onHintClick} disabled={busy}>
                  <span className="rung-dot" aria-hidden="true">
                    {level}
                  </span>
                  <span className="rung-text">
                    <span className="rung-label">{busy ? "Getting a hint..." : `Show hint ${String(level)}: ${HINT_LABELS[level] ?? "Hint"}`}</span>
                    <span className="cost">{HINT_COSTS[level] ?? ""}</span>
                  </span>
                </button>
              </li>
            );
          }
          return (
            <li key={level} className={classes}>
              <span className="rung-dot" aria-hidden="true">
                {level <= used ? "✓" : level}
              </span>
              <span>
                {HINT_LABELS[level] ?? "Hint"}
                {level <= used && <span className="sr-only"> (used)</span>}
                <span className="cost">{HINT_COSTS[level] ?? ""}</span>
              </span>
            </li>
          );
        })}
      </ol>
      {review && <p className="help">A review allows one nudge, so your answer still counts as your own.</p>}
      <div aria-live="polite">
        {hints.length === 0 && <p className="muted">No hints used yet. Trying first is the quickest way to learn.</p>}
        <ol className="plain hint-list">
          {hints.map((h) => (
            <li key={h.level}>
              <strong>
                Hint {h.level} of {max}: {HINT_LABELS[h.level] ?? "Hint"}
              </strong>
              <RichText text={h.text} />
            </li>
          ))}
        </ol>
      </div>
      {confirming && (
        <div role="group" aria-label="Confirm full solution" className="panel warn">
          <p>
            <strong>This shows the whole solution.</strong> It is recorded, and your level will not go up until you answer another question
            correctly without hints.
          </p>
          <div className="actions">
            <button type="button" className="btn btn-primary btn-sm" onClick={() => void request(true)} disabled={busy}>
              Yes, show the full solution
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => {
                setConfirming(false);
              }}
              disabled={busy}
            >
              Not yet
            </button>
          </div>
        </div>
      )}
      {exhausted && <p className="muted">{review ? "That was the one hint a review allows. Give it your best answer." : "You have used every hint for this question."}</p>}
      {error !== null && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
    </section>
  );
}

/** The question and answer form. Hints are rendered separately (in the session rail) via `Hints`. */
export function QuestionForm({
  sessionId,
  question,
  allowWorking = true,
  hintsInRail = false,
}: {
  sessionId: string;
  question: QuestionView;
  /** Off for the starting check, which is short and only measures what the learner already knows. */
  allowWorking?: boolean;
  /** Hints are offered in the rail: on phones, where the rail sits under the form, the action bar gets a button to jump there. */
  hintsInRail?: boolean;
}) {
  const [state, action, pending] = useActionState(submitAnswerAction.bind(null, sessionId), initialFormState);
  const errorId = "answer-error";
  const helpId = "answer-help";
  return (
    <>
      {/* E-006 adds the source ("Past question 2022 Q1") and answer-status ("Answer verified") chips to this row once questions carry them. */}
      <ul className="question-meta" aria-label="About this question">
        <li className="q-chip">{ANSWER_KIND[question.answerType]}</li>
      </ul>
      <div className="question-box">
        <RichText text={question.prompt} />
      </div>
      <form action={action} aria-describedby={state.error ? errorId : helpId}>
        <input type="hidden" name="questionId" value={question.id} />
        <p id={helpId} className="help">
          {question.sqlOutput
            ? "Enter the complete SQL result table as tab-separated text, including its header and rows. Keep capitalization and row order."
            : question.answerType === "code" && question.codeLanguage === "c"
              ? "Write a C program. Its printed output is checked against the expected output."
              : ANSWER_HELP[question.answerType]}
        </p>
        {question.answerType === "multiple_choice" && question.options ? (
          <fieldset>
            <legend>Choose one answer</legend>
            {question.options.map((o) => (
              <label key={o.id} className="choice">
                <input type="radio" name="response" value={o.id} required />
                <span>{o.text}</span>
              </label>
            ))}
          </fieldset>
        ) : question.answerType === "code" ? (
          <CodeEditor language={question.codeLanguage ?? "python"} />
        ) : question.answerType === "exact_value" ? (
          <div className="field">
            <label htmlFor="response">Your answer</label>
            {question.sqlOutput ? (
              <textarea id="response" name="response" rows={8} required maxLength={4000} />
            ) : (
              <>
                <input id="response" name="response" type="text" required autoComplete="off" maxLength={500} />
                <VoiceInputButton targetId="response" />
              </>
            )}
          </div>
        ) : (
          <div className="field">
            <label htmlFor="response">Your answer</label>
            <textarea id="response" name="response" rows={6} required maxLength={4000} />
            <VoiceInputButton targetId="response" />
          </div>
        )}
        {allowWorking && question.acceptsWorking && <WorkingField sessionId={sessionId} />}
        <fieldset className="segmented">
          <legend>How sure are you?</legend>
          <div className="segmented-options">
            {CONFIDENCE.map(({ value, label }) => (
              <label key={value}>
                <input type="radio" name="selfReportedConfidence" value={value} required />
                {label}
              </label>
            ))}
          </div>
        </fieldset>
        {state.error && (
          <p id={errorId} role="alert" className="error">
            {state.error}
          </p>
        )}
        <div className="actions action-bar">
          <button type="submit" className="btn btn-primary" disabled={pending}>
            {pending ? "Checking..." : "Submit answer"}
          </button>
          {/* Skips the required answer and confidence: not knowing is a useful answer, guessing is not. */}
          <button type="submit" name="dontKnow" value="1" formNoValidate className="btn btn-secondary" disabled={pending}>
            I don&apos;t know
          </button>
          {hintsInRail && (
            <a className="btn btn-secondary hints-jump" href="#hints">
              Hints<span className="sr-only">: see each one and what it costs</span>
            </a>
          )}
        </div>
      </form>
      {/* Outside the answer form: the report has a form of its own. */}
      <div className="report-row">
        <ReportQuestion sessionId={sessionId} questionId={question.id} />
      </div>
    </>
  );
}

"use client";

import { useActionState, useState } from "react";
import type { QuestionView } from "@tutorio/learning";
import { requestHintAction, submitAnswerAction } from "@/app/actions";
import { initialFormState } from "@/lib/learning-actions";
import { RichText } from "../../../_components/rich-text";
import { VoiceInputButton } from "../../../_components/voice-input-button";
import { CodeEditor } from "./code-editor";
import { WorkingField } from "./working-field";

interface Hint {
  level: number;
  text: string;
}

function Hints({ sessionId, question }: { sessionId: string; question: QuestionView }) {
  const [hints, setHints] = useState<Hint[]>(question.hints);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const nextLevel = hints.reduce((max, h) => Math.max(max, h.level), question.hintLevelUsed) + 1;
  const exhausted = nextLevel > question.maxHintLevel;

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
    if (nextLevel === question.maxHintLevel) setConfirming(true);
    else void request(false);
  }

  return (
    <section aria-labelledby="hints-heading">
      <h2 id="hints-heading">Hints</h2>
      <div aria-live="polite">
        {hints.length === 0 && <p className="muted">No hints used yet.</p>}
        <ol className="plain">
          {hints.map((h) => (
            <li key={h.level}>
              <strong>Hint {h.level}:</strong> <RichText text={h.text} />
            </li>
          ))}
        </ol>
      </div>
      {!exhausted && !confirming && (
        <button type="button" className="secondary" onClick={onHintClick} disabled={busy}>
          {busy ? "Getting a hint..." : "Get a hint"}
        </button>
      )}
      {confirming && (
        <div role="group" aria-label="Confirm full solution">
          <p>The next step shows the full solution, and using it will be recorded. Show it anyway?</p>
          <button type="button" onClick={() => void request(true)} disabled={busy}>
            Yes, show the full solution
          </button>{" "}
          <button type="button" className="secondary" onClick={() => {
              setConfirming(false);
            }} disabled={busy}>
            Not yet
          </button>
        </div>
      )}
      {exhausted && <p className="muted">You have used every hint for this question.</p>}
      {error !== null && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
    </section>
  );
}

export function QuestionForm({
  sessionId,
  question,
  canHint,
}: {
  sessionId: string;
  question: QuestionView;
  canHint: boolean;
}) {
  const [state, action, pending] = useActionState(submitAnswerAction.bind(null, sessionId), initialFormState);
  const errorId = "answer-error";
  return (
    <>
      <form action={action} aria-describedby={state.error ? errorId : undefined}>
        <input type="hidden" name="questionId" value={question.id} />
        <RichText text={question.prompt} />
        {question.answerType === "multiple_choice" && question.options ? (
          <fieldset>
            <legend>Choose one answer</legend>
            {question.options.map((o) => (
              <label key={o.id} className="choice">
                <input type="radio" name="response" value={o.id} required />
                {o.text}
              </label>
            ))}
          </fieldset>
        ) : question.answerType === "code" ? (
          <CodeEditor />
        ) : question.answerType === "exact_value" ? (
          <div className="field">
            <label htmlFor="response">Your answer</label>
            <input id="response" name="response" type="text" required autoComplete="off" maxLength={500} />
            <VoiceInputButton targetId="response" />
          </div>
        ) : (
          <div className="field">
            <label htmlFor="response">Your answer</label>
            <textarea id="response" name="response" rows={6} required maxLength={4000} />
            <VoiceInputButton targetId="response" />
          </div>
        )}
        {question.acceptsWorking && <WorkingField sessionId={sessionId} />}
        <fieldset>
          <legend>How confident are you in this answer?</legend>
          {(["low", "medium", "high"] as const).map((level) => (
            <label key={level} className="choice">
              <input type="radio" name="selfReportedConfidence" value={level} required />
              {level[0]?.toUpperCase()}
              {level.slice(1)}
            </label>
          ))}
        </fieldset>
        {state.error && (
          <p id={errorId} role="alert" className="error">
            {state.error}
          </p>
        )}
        <button type="submit" disabled={pending}>
          {pending ? "Checking..." : "Submit answer"}
        </button>
        {/* Skips the required answer and confidence: not knowing is a useful answer, guessing is not. */}
        <button type="submit" name="dontKnow" value="1" formNoValidate className="secondary" disabled={pending}>
          I don&apos;t know
        </button>
      </form>
      {canHint && <Hints sessionId={sessionId} question={question} />}
    </>
  );
}

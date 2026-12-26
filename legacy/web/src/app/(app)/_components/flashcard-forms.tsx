"use client";

import { useActionState, useState } from "react";
import { initialFormState, type FormState } from "@/lib/form-state";
import { JobRunSteps } from "./run-steps";
import "./flashcards.css";

type Action = (prev: FormState, form: FormData) => Promise<FormState>;

export interface ReviewCard {
  id: string;
  front: string;
  back: string;
  sourceQuote: string;
  fileName: string;
  page: number | null;
}

const RATINGS = [
  { value: "again", label: "Again" },
  { value: "hard", label: "Hard" },
  { value: "good", label: "Good" },
  { value: "easy", label: "Easy" },
] as const;

/**
 * One due card: the front, then on "Show answer" the back with where it came from and the four ratings. The parent
 * keys this by card id, so the next card starts hidden again.
 */
export function FlashcardReview({ card, rate }: { card: ReviewCard; rate: Action }) {
  const [shown, setShown] = useState(false);
  const [state, formAction, pending] = useActionState(rate, initialFormState);
  return (
    <article className="flashcard" aria-live="polite">
      <p className="flashcard-label">Question</p>
      <p className="flashcard-front">{card.front}</p>
      {!shown ? (
        <>
          {/* Recall before reading: the student answers in their head before the back appears. */}
          <p className="flashcard-hint">Answer it in your head first, then check.</p>
          <button type="button" className="btn btn-primary flashcard-reveal" onClick={() => { setShown(true); }}>
            Show answer
          </button>
        </>
      ) : (
        <>
          <p className="flashcard-label">Answer</p>
          <p className="flashcard-back">{card.back}</p>
          <figure className="flashcard-source">
            <blockquote>&ldquo;{card.sourceQuote}&rdquo;</blockquote>
            <figcaption>
              From {card.fileName}
              {card.page !== null && `, page ${String(card.page)}`}
            </figcaption>
          </figure>
          <p className="flashcard-label" id={`rate-${card.id}`}>
            How well did you remember it?
          </p>
          <form action={formAction} className="flashcard-ratings" aria-labelledby={`rate-${card.id}`}>
            {RATINGS.map((r) => (
              <button key={r.value} type="submit" name="rating" value={r.value} className={`btn btn-sm ${r.value === "good" ? "btn-primary" : "btn-secondary"}`} disabled={pending}>
                {r.label}
              </button>
            ))}
          </form>
        </>
      )}
      {state.error && (
        <p role="alert" className="error">
          {state.error}
        </p>
      )}
    </article>
  );
}

/** "Make flashcards" on a ready upload: queues the build job and says so. The action returns the job id on success. */
export function MakeFlashcardsButton({ action, fileName, deckHref }: { action: () => Promise<FormState>; fileName: string; deckHref: string }) {
  const [state, formAction, pending] = useActionState(() => action(), initialFormState);
  const sent = typeof state.jobId === "string";
  return (
    <form action={formAction}>
      <button type="submit" className="btn btn-secondary btn-sm" disabled={pending} aria-label={`Make flashcards from ${fileName}`}>
        {pending ? "Starting..." : "Make flashcards"}
      </button>
      {state.error ? (
        <p role="alert" className="error">
          {state.error}
        </p>
      ) : (
        sent && (
          <p className="material-note" role="status">
            Making cards in the background. <a href={deckHref}>Open flashcards</a>
          </p>
        )
      )}
    </form>
  );
}

/** The next step once a study pack is made: recall comes first, so it points at the flashcards. */
export function StudyPackReady({ deckHref }: { deckHref: string }) {
  return (
    <p>
      Your study pack is ready. <a href={deckHref}>Start with the flashcards</a>
    </p>
  );
}

/**
 * "Make study pack" on a ready upload: queues notes, a practice quiz and flashcards in one go, then follows the job's
 * steps in plain words. The action returns the job id on success.
 */
export function MakeStudyPackButton({ action, fileName, deckHref }: { action: () => Promise<FormState>; fileName: string; deckHref?: string }) {
  const [state, formAction, pending] = useActionState(() => action(), initialFormState);
  const jobId = typeof state.jobId === "string" ? state.jobId : null;
  const [ended, setEnded] = useState<string | null>(null);
  return (
    <form action={formAction}>
      <button type="submit" className="btn btn-secondary btn-sm" disabled={pending || jobId !== null} aria-label={`Make study pack from ${fileName}`}>
        {pending ? "Starting..." : "Make study pack"}
      </button>
      {state.error ? (
        <p role="alert" className="error">
          {state.error}
        </p>
      ) : (
        jobId !== null && (
          <div className="material-note" role="status">
            <p>Making your notes, a practice quiz and flashcards. Quiz answers stay practice only until they are checked.</p>
            <JobRunSteps key={jobId} jobId={jobId} label="Study pack steps" onEnd={setEnded} />
            {ended === "succeeded" && deckHref !== undefined && <StudyPackReady deckHref={deckHref} />}
          </div>
        )
      )}
    </form>
  );
}

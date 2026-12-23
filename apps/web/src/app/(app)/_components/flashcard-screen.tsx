import type { FlashcardRow } from "@tutorio/db";
import type { FormState } from "@/lib/form-state";
import { FlashcardReview, type ReviewCard } from "./flashcard-forms";
import { BackButton } from "./row-icons";
import "./flashcards.css";

type Action = (prev: FormState, form: FormData) => Promise<FormState>;

/** With nothing due, say when the next card comes back so the student knows when to return. */
export function nothingDueLine(deck: readonly Pick<FlashcardRow, "dueAt">[], now: Date): string {
  const upcoming = deck.map((c) => c.dueAt).filter((d) => d > now);
  if (upcoming.length === 0) return "Nothing due right now. Come back later.";
  const next = upcoming.reduce((a, b) => (b < a ? b : a));
  return `Nothing due right now. Your next card is due ${next.toLocaleDateString("en-GB")}.`;
}

/**
 * The deck and review screen shared by a topic course and a semester module: the next due card, then every card in
 * the deck. Reviews only reschedule cards; they never change mastery.
 */
export function FlashcardScreen({
  title,
  backHref,
  backLabel,
  materialsHref,
  deck,
  due,
  fileNames,
  rateFor,
  now,
}: {
  title: string;
  backHref: string;
  backLabel: string;
  materialsHref: string;
  deck: readonly FlashcardRow[];
  due: readonly FlashcardRow[];
  fileNames: ReadonlyMap<string, string>;
  /** The server action that rates one card, bound to its id. */
  rateFor: (cardId: string) => Action;
  now: Date;
}) {
  const next = due[0];
  const card: ReviewCard | null =
    next === undefined ? null : { id: next.id, front: next.front, back: next.back, sourceQuote: next.sourceQuote, page: next.page, fileName: fileNames.get(next.uploadId) ?? "your file" };
  return (
    <div className="flashcards-page">
      <div className="course-head">
        <BackButton href={backHref} label={backLabel} />
        <p className="course-kicker">{title} · Flashcards</p>
      </div>
      <h1>Flashcards</h1>

      <section aria-labelledby="review-heading">
        <h2 id="review-heading">Review</h2>
        {deck.length === 0 ? (
          <p>
            No cards yet. Open <a href={materialsHref}>your materials</a> and press &ldquo;Make flashcards&rdquo; on a file.
          </p>
        ) : card === null ? (
          <p>{nothingDueLine(deck, now)}</p>
        ) : (
          <>
            <p className="help">
              {due.length} {due.length === 1 ? "card" : "cards"} due now.
            </p>
            <FlashcardReview key={card.id} card={card} rate={rateFor(card.id)} />
          </>
        )}
      </section>

      {deck.length > 0 && (
        <section aria-labelledby="deck-heading">
          <h2 id="deck-heading">
            All cards <span className="module-count">({String(deck.length)})</span>
          </h2>
          <ul className="flashcard-deck">
            {deck.map((c) => (
              <li key={c.id}>
                <p>{c.front}</p>
                <p className="flashcard-due">{c.dueAt <= now ? "Due now" : `Next ${c.dueAt.toLocaleDateString("en-GB")}`}</p>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

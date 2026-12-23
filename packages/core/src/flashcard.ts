/**
 * Flashcard scheduling (P-005): an SM-2 style spaced-repetition rule. Flashcards are a recall aid built from the
 * student's own uploads; they never feed mastery, so this rule only decides when a card is next due.
 */
export const FLASHCARD_RATINGS = ["again", "hard", "good", "easy"] as const;
export type FlashcardRating = (typeof FLASHCARD_RATINGS)[number];

export interface FlashcardState {
  ease: number;
  intervalDays: number;
  reps: number;
  lapses: number;
  dueAt: Date;
}

export const FLASHCARD_START_EASE = 2.5;
export const FLASHCARD_MIN_EASE = 1.3;
/** A failed card comes back within the same sitting. */
export const FLASHCARD_RELEARN_MINUTES = 10;
const EASY_BONUS = 1.3;
const HARD_FACTOR = 1.2;
const DAY_MS = 86_400_000;

export const isFlashcardRating = (value: unknown): value is FlashcardRating =>
  typeof value === "string" && (FLASHCARD_RATINGS as readonly string[]).includes(value);

/** A card that has never been reviewed: due now. */
export const newFlashcardState = (now: Date): FlashcardState => ({
  ease: FLASHCARD_START_EASE,
  intervalDays: 0,
  reps: 0,
  lapses: 0,
  dueAt: now,
});

const round2 = (n: number): number => Math.round(n * 100) / 100;
const clampEase = (ease: number): number => Math.max(FLASHCARD_MIN_EASE, round2(ease));

/** The next state after one review. Pure: same input, same output; the input is not changed. */
export function scheduleFlashcard(state: FlashcardState, rating: FlashcardRating, now: Date): FlashcardState {
  if (rating === "again") {
    return {
      ease: clampEase(state.ease - 0.2),
      intervalDays: 0,
      reps: 0,
      lapses: state.reps > 0 ? state.lapses + 1 : state.lapses,
      dueAt: new Date(now.getTime() + FLASHCARD_RELEARN_MINUTES * 60_000),
    };
  }
  const ease = clampEase(state.ease + (rating === "hard" ? -0.15 : rating === "easy" ? 0.15 : 0));
  let intervalDays: number;
  if (state.reps === 0) {
    intervalDays = rating === "easy" ? 4 : 1;
  } else if (state.reps === 1) {
    intervalDays = rating === "hard" ? 3 : rating === "easy" ? 8 : 6;
  } else if (rating === "hard") {
    intervalDays = Math.max(state.intervalDays + 1, Math.round(state.intervalDays * HARD_FACTOR));
  } else if (rating === "easy") {
    intervalDays = Math.round(state.intervalDays * ease * EASY_BONUS);
  } else {
    intervalDays = Math.round(state.intervalDays * ease);
  }
  intervalDays = Math.max(1, intervalDays);
  return { ease, intervalDays, reps: state.reps + 1, lapses: state.lapses, dueAt: new Date(now.getTime() + intervalDays * DAY_MS) };
}

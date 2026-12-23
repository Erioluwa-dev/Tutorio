import { daysUntilExam } from "@tutorio/core";

/** Something due now, shown on Today. `id` is stable within a day so a dismissal sticks. */
export interface Reminder {
  id: string;
  title: string;
  detail: string;
  href: string;
  action: string;
}

/** Existing data the reminder sources read. Extend this when a new source needs more. */
export interface ReminderInput {
  now: Date;
  dueReviews: readonly { conceptId: string; conceptName: string }[];
  /** Confirmed exam dates for enrolled modules. */
  exams: readonly { moduleId: string; code: string; examAt: Date }[];
  streak: { current: number; atRisk: boolean } | null;
  /** Decks (course or module) with flashcards due now, one entry per deck. */
  dueFlashcardDecks: readonly { href: string; count: number }[];
}

export type ReminderSource = (input: ReminderInput) => Reminder[];

const plural = (n: number, one: string, many: string): string => `${String(n)} ${n === 1 ? one : many}`;

export const dueReviewsSource: ReminderSource = ({ dueReviews }) => {
  if (dueReviews.length === 0) return [];
  const names = dueReviews.slice(0, 3).map((review) => review.conceptName).join(", ");
  const more = dueReviews.length > 3 ? ` and ${String(dueReviews.length - 3)} more` : "";
  return [{ id: "reviews", title: `${plural(dueReviews.length, "review", "reviews")} due`, detail: `${names}${more}`, href: "/review", action: "Review" }];
};

/** One reminder for all due cards; it opens the busiest deck so one tap starts the biggest pile. */
export const flashcardsDueSource: ReminderSource = ({ dueFlashcardDecks }) => {
  const total = dueFlashcardDecks.reduce((n, deck) => n + deck.count, 0);
  const busiest = dueFlashcardDecks.reduce<{ href: string; count: number } | null>((best, deck) => (best === null || deck.count > best.count ? deck : best), null);
  if (total === 0 || busiest === null) return [];
  return [{ id: "flashcards", title: `${plural(total, "flashcard", "flashcards")} due`, detail: "A few minutes of recall keeps them fresh.", href: busiest.href, action: "Review" }];
};

/** Exams under 14 days away that have not started. */
export const examCountdownSource: ReminderSource = ({ exams, now }) =>
  exams.flatMap((exam) => {
    const days = daysUntilExam(exam.examAt, now);
    if (days < 0 || days >= 14) return [];
    const when = days === 0 ? "today" : `in ${plural(days, "day", "days")}`;
    return [{ id: `exam:${exam.moduleId}`, title: `${exam.code} exam ${when}`, detail: "Practise the topics past papers test most.", href: `/semester/${exam.moduleId}`, action: "Open" }];
  });

export const streakAtRiskSource: ReminderSource = ({ streak }) =>
  streak === null || !streak.atRisk
    ? []
    : [{ id: "streak", title: `Keep your ${String(streak.current)}-day streak`, detail: "Answer a question today to keep it going.", href: "/semester", action: "Study" }];

/** The one place to add a reminder source. */
export const DEFAULT_REMINDER_SOURCES: readonly ReminderSource[] = [dueReviewsSource, flashcardsDueSource, examCountdownSource, streakAtRiskSource];

export function collectReminders(input: ReminderInput, sources: readonly ReminderSource[] = DEFAULT_REMINDER_SOURCES): Reminder[] {
  return sources.flatMap((source) => source(input));
}

type DismissStorage = Pick<Storage, "getItem" | "setItem">;

/** Dismissals live on this device only, one key per reminder per local day (YYYY-MM-DD). */
export function reminderDismissKey(id: string, day: string): string {
  return `tutorio.reminder.dismissed:${id}:${day}`;
}

/** Storage can be missing or throw (private windows, blocked site data), so every access is guarded. */
export function isReminderDismissed(storage: DismissStorage | undefined, id: string, day: string): boolean {
  try {
    return storage?.getItem(reminderDismissKey(id, day)) === "1";
  } catch {
    return false;
  }
}

export function dismissReminder(storage: DismissStorage | undefined, id: string, day: string): void {
  try {
    storage?.setItem(reminderDismissKey(id, day), "1");
  } catch {
    // Without storage the reminder comes back on the next visit; nothing else depends on it.
  }
}

/** The device's local calendar day, YYYY-MM-DD. */
export function localDay(now: Date): string {
  const pad = (n: number): string => String(n).padStart(2, "0");
  return `${String(now.getFullYear())}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

import { describe, expect, test } from "bun:test";
import {
  collectReminders,
  DEFAULT_REMINDER_SOURCES,
  dismissReminder,
  examCountdownSource,
  isReminderDismissed,
  localDay,
  reminderDismissKey,
  streakAtRiskSource,
  dueReviewsSource,
  flashcardsDueSource,
  type ReminderInput,
  type ReminderSource,
} from "./reminders";

const now = new Date("2026-01-01T12:00:00Z");

function input(over: Partial<ReminderInput> = {}): ReminderInput {
  return { now, dueReviews: [], exams: [], streak: null, dueFlashcardDecks: [], ...over };
}

function memoryStorage(): Pick<Storage, "getItem" | "setItem"> {
  const items = new Map<string, string>();
  return { getItem: (key) => items.get(key) ?? null, setItem: (key, value) => { items.set(key, value); } };
}

describe("reminder sources", () => {
  test("due reviews give one reminder counting every due concept", () => {
    expect(dueReviewsSource(input())).toEqual([]);
    const [reminder] = dueReviewsSource(input({ dueReviews: [{ conceptId: "a", conceptName: "Base case" }, { conceptId: "b", conceptName: "Call stack" }] }));
    expect(reminder).toMatchObject({ id: "reviews", title: "2 reviews due", href: "/review" });
    expect(dueReviewsSource(input({ dueReviews: [{ conceptId: "a", conceptName: "Base case" }] }))[0]?.title).toBe("1 review due");
  });

  test("exam countdown only for exams under 14 days away and not passed", () => {
    const reminders = examCountdownSource(input({ exams: [
      { moduleId: "soon", code: "MTH101", examAt: new Date("2026-01-04T08:00:00Z") },
      { moduleId: "today", code: "PHY101", examAt: new Date("2026-01-01T15:00:00Z") },
      { moduleId: "edge", code: "CHM101", examAt: new Date("2026-01-15T08:00:00Z") },
      { moduleId: "far", code: "BIO101", examAt: new Date("2026-02-01T08:00:00Z") },
      { moduleId: "gone", code: "OLD101", examAt: new Date("2025-12-30T08:00:00Z") },
    ] }));
    expect(reminders.map((r) => r.id)).toEqual(["exam:soon", "exam:today"]);
    expect(reminders[0]).toMatchObject({ title: "MTH101 exam in 3 days", href: "/semester/soon" });
    expect(reminders[1]?.title).toBe("PHY101 exam today");
  });

  test("streak reminder only when the streak is at risk", () => {
    expect(streakAtRiskSource(input({ streak: { current: 4, atRisk: false } }))).toEqual([]);
    expect(streakAtRiskSource(input({ streak: { current: 4, atRisk: true } }))[0]).toMatchObject({ id: "streak", title: "Keep your 4-day streak" });
  });

  test("due flashcards give one reminder with the total, opening the deck with the most due", () => {
    expect(flashcardsDueSource(input())).toEqual([]);
    const [reminder] = flashcardsDueSource(input({ dueFlashcardDecks: [
      { href: "/courses/c1/flashcards", count: 3 },
      { href: "/semester/m1/flashcards", count: 9 },
    ] }));
    expect(reminder).toMatchObject({ id: "flashcards", title: "12 flashcards due", href: "/semester/m1/flashcards" });
    expect(flashcardsDueSource(input({ dueFlashcardDecks: [{ href: "/x", count: 1 }] }))[0]?.title).toBe("1 flashcard due");
  });

  test("the default sources are the single list collected, in order", () => {
    expect(DEFAULT_REMINDER_SOURCES).toEqual([dueReviewsSource, flashcardsDueSource, examCountdownSource, streakAtRiskSource]);
    const all = collectReminders(input({
      dueReviews: [{ conceptId: "a", conceptName: "A" }],
      dueFlashcardDecks: [{ href: "/courses/c1/flashcards", count: 2 }],
      exams: [{ moduleId: "m", code: "MTH101", examAt: new Date("2026-01-03T08:00:00Z") }],
      streak: { current: 2, atRisk: true },
    }));
    expect(all.map((r) => r.id)).toEqual(["reviews", "flashcards", "exam:m", "streak"]);
  });

  test("an added source joins the list", () => {
    const extra: ReminderSource = () => [{ id: "cards", title: "Cards due", detail: "", href: "/cards", action: "Open" }];
    expect(collectReminders(input(), [...DEFAULT_REMINDER_SOURCES, extra]).map((r) => r.id)).toEqual(["cards"]);
  });
});

describe("dismiss on this device", () => {
  test("is keyed by reminder id and day", () => {
    expect(reminderDismissKey("exam:m", "2026-01-01")).toBe("tutorio.reminder.dismissed:exam:m:2026-01-01");
    const storage = memoryStorage();
    expect(isReminderDismissed(storage, "streak", "2026-01-01")).toBe(false);
    dismissReminder(storage, "streak", "2026-01-01");
    expect(isReminderDismissed(storage, "streak", "2026-01-01")).toBe(true);
    expect(isReminderDismissed(storage, "streak", "2026-01-02")).toBe(false);
    expect(isReminderDismissed(storage, "reviews", "2026-01-01")).toBe(false);
  });

  test("missing or blocked storage never breaks Today", () => {
    const blocked = {
      getItem: (): string | null => { throw new Error("blocked"); },
      setItem: (): void => { throw new Error("blocked"); },
    };
    expect(isReminderDismissed(undefined, "streak", "2026-01-01")).toBe(false);
    expect(isReminderDismissed(blocked, "streak", "2026-01-01")).toBe(false);
    expect(() => {
      dismissReminder(blocked, "streak", "2026-01-01");
      dismissReminder(undefined, "streak", "2026-01-01");
    }).not.toThrow();
  });

  test("local day is the device calendar date", () => {
    expect(localDay(new Date(2026, 0, 5, 23, 30))).toBe("2026-01-05");
  });
});

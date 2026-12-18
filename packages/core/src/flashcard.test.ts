import { describe, expect, test } from "bun:test";
import { FLASHCARD_MIN_EASE, newFlashcardState, scheduleFlashcard, type FlashcardState } from "./flashcard";

const now = new Date("2026-12-18T10:00:00.000Z");
const DAY = 86_400_000;
const daysFrom = (d: Date, days: number): Date => new Date(d.getTime() + days * DAY);

const reviewed = (over: Partial<FlashcardState> = {}): FlashcardState => ({
  ease: 2.5,
  intervalDays: 6,
  reps: 2,
  lapses: 0,
  dueAt: now,
  ...over,
});

describe("newFlashcardState", () => {
  test("is due immediately with default ease", () => {
    const s = newFlashcardState(now);
    expect(s).toEqual({ ease: 2.5, intervalDays: 0, reps: 0, lapses: 0, dueAt: now });
  });
});

describe("scheduleFlashcard", () => {
  test("again on a new card: lapse not counted, due in 10 minutes, reps reset", () => {
    const s = scheduleFlashcard(newFlashcardState(now), "again", now);
    expect(s.reps).toBe(0);
    expect(s.lapses).toBe(0);
    expect(s.intervalDays).toBe(0);
    expect(s.dueAt.getTime()).toBe(now.getTime() + 10 * 60_000);
    expect(s.ease).toBeCloseTo(2.3);
  });

  test("again on a learned card counts a lapse and resets the interval", () => {
    const s = scheduleFlashcard(reviewed({ reps: 4, intervalDays: 20 }), "again", now);
    expect(s.lapses).toBe(1);
    expect(s.reps).toBe(0);
    expect(s.intervalDays).toBe(0);
    expect(s.ease).toBeCloseTo(2.3);
  });

  test("good on a new card: 1 day, then 6 days, then interval * ease", () => {
    const first = scheduleFlashcard(newFlashcardState(now), "good", now);
    expect(first.intervalDays).toBe(1);
    expect(first.reps).toBe(1);
    expect(first.dueAt).toEqual(daysFrom(now, 1));
    const second = scheduleFlashcard(first, "good", now);
    expect(second.intervalDays).toBe(6);
    const third = scheduleFlashcard(second, "good", now);
    expect(third.intervalDays).toBe(15);
    expect(third.ease).toBeCloseTo(2.5);
  });

  test("hard lowers ease and grows the interval slowly", () => {
    const s = scheduleFlashcard(reviewed(), "hard", now);
    expect(s.ease).toBeCloseTo(2.35);
    expect(s.intervalDays).toBe(7);
    expect(s.reps).toBe(3);
  });

  test("easy raises ease and adds a bonus", () => {
    const s = scheduleFlashcard(reviewed(), "easy", now);
    expect(s.ease).toBeCloseTo(2.65);
    expect(s.intervalDays).toBe(Math.round(6 * 2.65 * 1.3));
    expect(s.dueAt).toEqual(daysFrom(now, s.intervalDays));
  });

  test("easy on a new card jumps to 4 days", () => {
    const s = scheduleFlashcard(newFlashcardState(now), "easy", now);
    expect(s.intervalDays).toBe(4);
  });

  test("ease never drops below the floor", () => {
    let s = reviewed({ ease: FLASHCARD_MIN_EASE });
    s = scheduleFlashcard(s, "again", now);
    s = scheduleFlashcard(s, "hard", now);
    expect(s.ease).toBe(FLASHCARD_MIN_EASE);
  });

  test("does not mutate its input", () => {
    const input = reviewed();
    const copy = { ...input };
    scheduleFlashcard(input, "easy", now);
    expect(input).toEqual(copy);
  });
});

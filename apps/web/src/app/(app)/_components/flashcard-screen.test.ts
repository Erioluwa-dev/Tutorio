import { describe, expect, test } from "bun:test";
import { nothingDueLine } from "./flashcard-screen";

describe("flashcard screen", () => {
  test("with nothing due, names the date the next card comes back", () => {
    const now = new Date("2026-12-18T10:00:00Z");
    const deck = [{ dueAt: new Date("2026-12-24T10:00:00Z") }, { dueAt: new Date("2026-12-20T10:00:00Z") }];
    expect(nothingDueLine(deck, now)).toBe("Nothing due right now. Your next card is due 20/12/2026.");
  });

  test("falls back to a plain line when no date is ahead", () => {
    expect(nothingDueLine([], new Date())).toBe("Nothing due right now. Come back later.");
  });
});

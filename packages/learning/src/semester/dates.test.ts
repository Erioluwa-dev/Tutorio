import { describe, expect, it } from "bun:test";
import { normalizeTimetableCode, parseExamDate } from "./dates";

describe("semester exam dates", () => {
  const now = new Date("2026-11-27T12:00:00Z");
  it("normalizes code case, spaces, and optional LAG prefix", () => {
    expect(normalizeTimetableCode(" LAG-CSC 103 ")).toBe("CSC103");
    expect(normalizeTimetableCode("csc103")).toBe("CSC103");
  });
  it("defaults missing time to 09:00 in Lagos and rejects invalid or out-of-window dates", () => {
    expect(parseExamDate("2027-02-05", "", now)?.toISOString()).toBe("2027-02-05T08:00:00.000Z");
    expect(parseExamDate("2027-02-05", "09:00", now)?.toISOString()).toBe("2027-02-05T08:00:00.000Z");
    expect(parseExamDate("2027-02-30", "09:00", now)).toBeNull();
    expect(parseExamDate("2027-02-05", "9:00", now)).toBeNull();
    expect(parseExamDate("2028-02-05", "09:00", now)).toBeNull();
  });
});

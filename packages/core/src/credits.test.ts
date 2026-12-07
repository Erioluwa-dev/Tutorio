import { describe, expect, test } from "bun:test";
import { CREDIT_WINDOWS, canSpend, creditWindows, type CreditEvent } from "./credits";

const NOW = new Date("2026-03-10T12:00:00Z");
const HOUR = 3_600_000;
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const ev = (kind: CreditEvent["kind"], credits: number, age: number, jobId: string | null = "j1"): CreditEvent => ({ kind, credits, jobId, createdAt: ago(age) });

describe("credit windows", () => {
  test("limits are 600 / 1500 / 7500 over 5h / 24h / 7d", () => {
    expect(CREDIT_WINDOWS.map((w) => [w.name, w.limit, w.ms])).toEqual([
      ["5h", 600, 5 * HOUR],
      ["24h", 1500, 24 * HOUR],
      ["7d", 7500, 168 * HOUR],
    ]);
  });

  test("no events: all room, nothing to free", () => {
    expect(creditWindows([], NOW)).toEqual([
      { name: "5h", used: 0, limit: 600, remaining: 600, nextFreeAt: null },
      { name: "24h", used: 0, limit: 1500, remaining: 1500, nextFreeAt: null },
      { name: "7d", used: 0, limit: 7500, remaining: 7500, nextFreeAt: null },
    ]);
  });

  test("a charge counts in every window it is inside and frees one window length after it was made", () => {
    const [a, b, c] = creditWindows([ev("charge", 100, 1 * HOUR)], NOW);
    expect([a?.used, b?.used, c?.used]).toEqual([100, 100, 100]);
    expect(a?.remaining).toBe(500);
    expect(a?.nextFreeAt).toEqual(new Date(ago(1 * HOUR).getTime() + 5 * HOUR));
    expect(b?.nextFreeAt).toEqual(new Date(ago(1 * HOUR).getTime() + 24 * HOUR));
    expect(c?.nextFreeAt).toEqual(new Date(ago(1 * HOUR).getTime() + 168 * HOUR));
  });

  test("boundary: an entry exactly one window old has expired, one millisecond younger still counts", () => {
    const at = (age: number) => creditWindows([ev("charge", 50, age)], NOW);
    expect(at(5 * HOUR)[0]?.used).toBe(0);
    expect(at(5 * HOUR - 1)[0]?.used).toBe(50);
    expect(at(5 * HOUR)[1]?.used).toBe(50);
    expect(at(24 * HOUR)[1]?.used).toBe(0);
    expect(at(24 * HOUR - 1)[1]?.used).toBe(50);
    expect(at(168 * HOUR)[2]?.used).toBe(0);
    expect(at(168 * HOUR - 1)[2]?.used).toBe(50);
    expect(at(5 * HOUR - 1)[0]?.nextFreeAt).toEqual(new Date(NOW.getTime() + 1));
  });

  test("old entries drop out of short windows but stay in long ones", () => {
    const w = creditWindows([ev("charge", 10, 2 * HOUR, "a"), ev("charge", 20, 10 * HOUR, "b"), ev("charge", 30, 3 * 24 * HOUR, "c"), ev("charge", 40, 8 * 24 * HOUR, "d")], NOW);
    expect(w.map((x) => x.used)).toEqual([10, 30, 60]);
  });

  test("nextFreeAt is when the oldest counted entry expires", () => {
    const w = creditWindows([ev("charge", 10, 4 * HOUR, "a"), ev("charge", 10, 1 * HOUR, "b")], NOW);
    expect(w[0]?.nextFreeAt).toEqual(new Date(NOW.getTime() + 1 * HOUR));
  });

  test("an open hold counts as used", () => {
    const w = creditWindows([ev("hold", 200, 1 * HOUR)], NOW);
    expect(w.map((x) => x.used)).toEqual([200, 200, 200]);
    expect(w[0]?.remaining).toBe(400);
  });

  test("a hold fully charged counts once, not twice", () => {
    const w = creditWindows([ev("hold", 200, 2 * HOUR), ev("charge", 200, 1 * HOUR)], NOW);
    expect(w[0]?.used).toBe(200);
  });

  test("hold, charge and release: the charge stays used and the release frees the rest", () => {
    const w = creditWindows([ev("hold", 200, 2 * HOUR), ev("charge", 120, 1 * HOUR), ev("release", 80, 1 * HOUR)], NOW);
    expect(w.map((x) => x.used)).toEqual([120, 120, 120]);
  });

  test("a hold released with no charge frees everything", () => {
    expect(creditWindows([ev("hold", 200, 2 * HOUR), ev("release", 200, 1 * HOUR)], NOW)[0]?.used).toBe(0);
  });

  test("a partial release leaves the rest held", () => {
    expect(creditWindows([ev("hold", 200, 2 * HOUR), ev("release", 50, 1 * HOUR)], NOW)[0]?.used).toBe(150);
  });

  test("a charge above the hold counts in full and the hold leaves nothing pending", () => {
    expect(creditWindows([ev("hold", 100, 2 * HOUR), ev("charge", 130, 1 * HOUR)], NOW)[0]?.used).toBe(130);
  });

  test("a charge made inside the window still counts when its hold is older than the window", () => {
    const w = creditWindows([ev("hold", 100, 6 * HOUR), ev("charge", 100, 1 * HOUR)], NOW);
    expect(w.map((x) => x.used)).toEqual([100, 100, 100]);
  });

  test("a release whose hold is older than the window does not make usage negative", () => {
    const w = creditWindows([ev("hold", 100, 6 * HOUR), ev("release", 100, 1 * HOUR), ev("charge", 30, 30 * 60_000, "other")], NOW);
    expect(w[0]?.used).toBe(30);
  });

  test("an unsettled hold ages out of a window like any entry", () => {
    const w = creditWindows([ev("hold", 100, 6 * HOUR)], NOW);
    expect(w.map((x) => x.used)).toEqual([0, 100, 100]);
  });

  test("holds are tracked per job", () => {
    const w = creditWindows([ev("hold", 100, HOUR, "a"), ev("hold", 100, HOUR, "b"), ev("release", 100, 0, "a")], NOW);
    expect(w[0]?.used).toBe(100);
  });

  test("entries with no job: a charge counts, a hold counts until it ages out, a release is ignored", () => {
    const w = creditWindows([ev("charge", 10, HOUR, null), ev("hold", 20, HOUR, null), ev("release", 20, 0, null)], NOW);
    expect(w[0]?.used).toBe(30);
  });

  test("entries in the future are not counted; input order does not matter", () => {
    const events = [ev("charge", 10, -HOUR, "f"), ev("charge", 5, 2 * HOUR, "a"), ev("hold", 7, HOUR, "b")];
    expect(creditWindows(events, NOW)[0]?.used).toBe(12);
    expect(creditWindows([...events].reverse(), NOW)).toEqual(creditWindows(events, NOW));
  });

  test("over the limit: remaining is 0, never negative", () => {
    const w = creditWindows([ev("charge", 700, HOUR)], NOW);
    expect(w[0]).toMatchObject({ used: 700, remaining: 0 });
    expect(w[1]?.remaining).toBe(800);
  });
});

describe("canSpend", () => {
  test("true when all three windows have room, exactly up to the limit", () => {
    expect(canSpend([], NOW, 600)).toBe(true);
    expect(canSpend([], NOW, 601)).toBe(false);
  });

  test("false when only the 5h window is short", () => {
    expect(canSpend([ev("charge", 500, HOUR)], NOW, 101)).toBe(false);
    expect(canSpend([ev("charge", 500, HOUR)], NOW, 100)).toBe(true);
  });

  test("false when only the 24h window is short", () => {
    // 1450 used 6 to 20 hours ago: the 5h window is empty, the 24h window has 50 left.
    const events = [ev("charge", 725, 6 * HOUR, "a"), ev("charge", 725, 20 * HOUR, "b")];
    expect(creditWindows(events, NOW).map((x) => x.remaining)).toEqual([600, 50, 6050]);
    expect(canSpend(events, NOW, 51)).toBe(false);
    expect(canSpend(events, NOW, 50)).toBe(true);
  });

  test("false when only the 7d window is short", () => {
    const events = [ev("charge", 7_450, 3 * 24 * HOUR)];
    expect(canSpend(events, NOW, 51)).toBe(false);
    expect(canSpend(events, NOW, 50)).toBe(true);
  });

  test("a held amount blocks spending until it is released", () => {
    const held = [ev("hold", 600, HOUR)];
    expect(canSpend(held, NOW, 1)).toBe(false);
    expect(canSpend([...held, ev("release", 600, 0)], NOW, 600)).toBe(true);
  });

  test("an old entry expiring makes room", () => {
    const events = [ev("charge", 600, 5 * HOUR - 1)];
    expect(canSpend(events, NOW, 1)).toBe(false);
    expect(canSpend(events, new Date(NOW.getTime() + 1), 1)).toBe(true);
  });

  test("zero is allowed; a negative, fractional or NaN amount is refused", () => {
    expect(canSpend([], NOW, 0)).toBe(true);
    expect(canSpend([], NOW, -1)).toBe(false);
    expect(canSpend([], NOW, 1.5)).toBe(false);
    expect(canSpend([], NOW, Number.NaN)).toBe(false);
  });
});

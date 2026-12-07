import { describe, expect, test } from "bun:test";
import { CREDIT_WINDOWS, canSpend, creditWindows, nextAvailableAt, type CreditEvent } from "./credits";

const NOW = new Date("2026-03-10T12:00:00Z");
const HOUR = 3_600_000;
const ago = (ms: number) => new Date(NOW.getTime() - ms);
let nextId = 1;
/** An entry. A hold is found by its `id`; a charge or release names it with `holdId`. */
const ev = (kind: CreditEvent["kind"], credits: number, age: number, holdId: number | null = null, id: number = nextId++): CreditEvent => ({ id, kind, credits, jobId: null, holdId, createdAt: ago(age) });
const hold = (id: number, credits: number, age: number) => ev("hold", credits, age, null, id);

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
      { name: "5h", used: 0, limit: 600, remaining: 600, oldestExpiresAt: null },
      { name: "24h", used: 0, limit: 1500, remaining: 1500, oldestExpiresAt: null },
      { name: "7d", used: 0, limit: 7500, remaining: 7500, oldestExpiresAt: null },
    ]);
  });

  test("a charge counts in every window it is inside and frees one window length after it was made", () => {
    const [a, b, c] = creditWindows([ev("charge", 100, 1 * HOUR)], NOW);
    expect([a?.used, b?.used, c?.used]).toEqual([100, 100, 100]);
    expect(a?.remaining).toBe(500);
    expect(a?.oldestExpiresAt).toEqual(new Date(ago(1 * HOUR).getTime() + 5 * HOUR));
    expect(b?.oldestExpiresAt).toEqual(new Date(ago(1 * HOUR).getTime() + 24 * HOUR));
    expect(c?.oldestExpiresAt).toEqual(new Date(ago(1 * HOUR).getTime() + 168 * HOUR));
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
    expect(at(5 * HOUR - 1)[0]?.oldestExpiresAt).toEqual(new Date(NOW.getTime() + 1));
  });

  test("old entries drop out of short windows but stay in long ones", () => {
    const w = creditWindows([ev("charge", 10, 2 * HOUR), ev("charge", 20, 10 * HOUR), ev("charge", 30, 3 * 24 * HOUR), ev("charge", 40, 8 * 24 * HOUR)], NOW);
    expect(w.map((x) => x.used)).toEqual([10, 30, 60]);
  });

  test("oldestExpiresAt is when the oldest counted entry expires", () => {
    const w = creditWindows([ev("charge", 10, 4 * HOUR), ev("charge", 10, 1 * HOUR)], NOW);
    expect(w[0]?.oldestExpiresAt).toEqual(new Date(NOW.getTime() + 1 * HOUR));
  });

  test("an open hold counts as used", () => {
    const w = creditWindows([hold(1, 200, HOUR)], NOW);
    expect(w.map((x) => x.used)).toEqual([200, 200, 200]);
    expect(w[0]?.remaining).toBe(400);
  });

  test("a hold fully charged counts once, not twice", () => {
    expect(creditWindows([hold(1, 200, 2 * HOUR), ev("charge", 200, HOUR, 1)], NOW)[0]?.used).toBe(200);
  });

  test("hold, charge and release: the charge stays used and the release frees the rest", () => {
    const w = creditWindows([hold(1, 200, 2 * HOUR), ev("charge", 120, HOUR, 1), ev("release", 80, HOUR, 1)], NOW);
    expect(w.map((x) => x.used)).toEqual([120, 120, 120]);
  });

  test("a hold released with no charge frees everything", () => {
    expect(creditWindows([hold(1, 200, 2 * HOUR), ev("release", 200, HOUR, 1)], NOW)[0]?.used).toBe(0);
  });

  test("a partial release leaves the rest held", () => {
    expect(creditWindows([hold(1, 200, 2 * HOUR), ev("release", 50, HOUR, 1)], NOW)[0]?.used).toBe(150);
  });

  test("a charge above the hold counts in full and the hold leaves nothing pending", () => {
    expect(creditWindows([hold(1, 100, 2 * HOUR), ev("charge", 130, HOUR, 1)], NOW)[0]?.used).toBe(130);
  });

  test("a charge made inside the window still counts when its hold is older than the window", () => {
    const w = creditWindows([hold(1, 100, 6 * HOUR), ev("charge", 100, HOUR, 1)], NOW);
    expect(w.map((x) => x.used)).toEqual([100, 100, 100]);
  });

  test("a release whose hold is older than the window does not make usage negative", () => {
    const w = creditWindows([hold(1, 100, 6 * HOUR), ev("release", 100, HOUR, 1), ev("charge", 30, 30 * 60_000)], NOW);
    expect(w[0]?.used).toBe(30);
  });

  test("an unsettled hold ages out of a window like any entry", () => {
    expect(creditWindows([hold(1, 100, 6 * HOUR)], NOW).map((x) => x.used)).toEqual([0, 100, 100]);
  });

  test("holds are paired one by one", () => {
    const w = creditWindows([hold(1, 100, HOUR), hold(2, 100, HOUR), ev("release", 100, 0, 1)], NOW);
    expect(w[0]?.used).toBe(100);
  });

  test("a second hold does not re-date the first: each keeps its own time", () => {
    const events = [hold(1, 100, 6 * HOUR), hold(2, 50, HOUR)];
    expect(creditWindows(events, NOW).map((x) => x.used)).toEqual([50, 150, 150]);
    expect(creditWindows(events, NOW)[0]?.oldestExpiresAt).toEqual(new Date(ago(HOUR).getTime() + 5 * HOUR));
    // Settling the first leaves the second at its own time.
    const settled = [...events, ev("release", 100, 0, 1)];
    expect(creditWindows(settled, NOW).map((x) => x.used)).toEqual([50, 50, 50]);
  });

  test("a charge or release with no hold: the charge counts at its own time, the release does nothing", () => {
    const w = creditWindows([ev("charge", 10, HOUR), ev("release", 20, 0), ev("charge", 5, HOUR, 99), ev("release", 5, 0, 99)], NOW);
    expect(w[0]?.used).toBe(15);
  });

  test("a hold with no settling entries counts until it ages out", () => {
    expect(creditWindows([ev("hold", 20, HOUR)], NOW)[0]?.used).toBe(20);
  });

  test("entries in the future are not counted; input order does not matter", () => {
    const events = [ev("charge", 10, -HOUR), ev("charge", 5, 2 * HOUR), hold(9, 7, HOUR)];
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
    const events = [ev("charge", 725, 6 * HOUR), ev("charge", 725, 20 * HOUR)];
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
    const held = [hold(1, 600, HOUR)];
    expect(canSpend(held, NOW, 1)).toBe(false);
    expect(canSpend([...held, ev("release", 600, 0, 1)], NOW, 600)).toBe(true);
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

describe("nextAvailableAt", () => {
  test("now when the amount fits now", () => {
    expect(nextAvailableAt([], NOW, 600)).toEqual(NOW);
    expect(nextAvailableAt([ev("charge", 500, HOUR)], NOW, 100)).toEqual(NOW);
    expect(nextAvailableAt([], NOW, 0)).toEqual(NOW);
  });

  test("null when the amount can never fit, or is not a whole number of 0 or more", () => {
    expect(nextAvailableAt([], NOW, 601)).toBeNull();
    expect(nextAvailableAt([], NOW, -1)).toBeNull();
    expect(nextAvailableAt([], NOW, 1.5)).toBeNull();
    expect(nextAvailableAt([], NOW, Number.NaN)).toBeNull();
  });

  test("the oldest entry expiring is not enough when the amount needs more than it frees", () => {
    const events = [ev("charge", 300, 4 * HOUR), ev("charge", 300, 2 * HOUR)];
    // 5h window is full. Freeing 300 leaves 300 room: 300 fits at the oldest expiry, 301 waits for the second.
    expect(nextAvailableAt(events, NOW, 300)).toEqual(new Date(NOW.getTime() + HOUR));
    expect(nextAvailableAt(events, NOW, 301)).toEqual(new Date(NOW.getTime() + 3 * HOUR));
  });

  test("many small entries: waits until enough of them have expired", () => {
    // 100 charges of 6 credits, one every 2 minutes, the oldest 4h58m old. The 5h window is exactly full.
    const events = Array.from({ length: 100 }, (_, i) => ev("charge", 6, 5 * HOUR - 120_000 - i * 120_000));
    expect(creditWindows(events, NOW)[0]?.remaining).toBe(0);
    const expiry = (i: number) => new Date(events[i]?.createdAt.getTime() ?? Number.NaN).getTime() + 5 * HOUR;
    // 30 credits need the 5 oldest entries gone.
    expect(nextAvailableAt(events, NOW, 30)).toEqual(new Date(expiry(4)));
    expect(nextAvailableAt(events, NOW, 31)).toEqual(new Date(expiry(5)));
    expect(nextAvailableAt(events, NOW, 600)).toEqual(new Date(expiry(99)));
    // The retry time is later than the oldest entry's expiry, which is what `oldestExpiresAt` alone would say.
    expect(creditWindows(events, NOW)[0]?.oldestExpiresAt).toEqual(new Date(expiry(0)));
  });

  test("the 5h window frees up but the 24h window is still full", () => {
    // 1500 spent 6 to 20 hours ago: 5h is empty, 24h is full until the 20h-old entry leaves 4h from now.
    const events = [ev("charge", 750, 6 * HOUR), ev("charge", 750, 20 * HOUR)];
    expect(nextAvailableAt(events, NOW, 1)).toEqual(new Date(NOW.getTime() + 4 * HOUR));
    expect(nextAvailableAt(events, NOW, 600)).toEqual(new Date(NOW.getTime() + 4 * HOUR));
    expect(nextAvailableAt([ev("charge", 1_000, 6 * HOUR), ev("charge", 500, 20 * HOUR)], NOW, 600)).toEqual(new Date(NOW.getTime() + 18 * HOUR));
  });

  test("the 5h and 24h windows free up but the 7d window is still full", () => {
    const events = [ev("charge", 7_500, 3 * 24 * HOUR)];
    expect(nextAvailableAt(events, NOW, 1)).toEqual(new Date(NOW.getTime() + 4 * 24 * HOUR));
  });

  test("the 5h window is the last to free up", () => {
    // 5h full from a recent charge, 24h and 7d have room.
    const events = [ev("charge", 600, 4 * HOUR)];
    expect(nextAvailableAt(events, NOW, 1)).toEqual(new Date(NOW.getTime() + HOUR));
  });

  test("an unsettled hold blocks until it ages out; a released one does not", () => {
    expect(nextAvailableAt([hold(1, 600, 2 * HOUR)], NOW, 1)).toEqual(new Date(NOW.getTime() + 3 * HOUR));
    expect(nextAvailableAt([hold(1, 600, 2 * HOUR), ev("release", 600, HOUR, 1)], NOW, 600)).toEqual(NOW);
  });

  test("the time it returns really has room, and one millisecond earlier does not", () => {
    const events = [ev("charge", 400, 4 * HOUR), ev("charge", 200, 3 * HOUR), ev("charge", 100, HOUR)];
    const at = nextAvailableAt(events, NOW, 250);
    expect(at).not.toBeNull();
    if (at === null) return;
    expect(canSpend(events, at, 250)).toBe(true);
    expect(canSpend(events, new Date(at.getTime() - 1), 250)).toBe(false);
  });
});

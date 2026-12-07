import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { formatWhen } from "@/lib/run-steps";
import { parseCredits, CreditsView, type CreditsState } from "./credits-view";

const wire = {
  windows: [
    { name: "5h", used: 100, limit: 600, remaining: 500, oldestExpiresAt: "2026-01-01T15:00:00.000Z" },
    { name: "24h", used: 300, limit: 1500, remaining: 1200, oldestExpiresAt: "2026-01-02T10:00:00.000Z" },
    { name: "7d", used: 0, limit: 7500, remaining: 7500, oldestExpiresAt: null },
  ],
  amount: 0,
  fits: true,
  nextAvailableAt: null,
};
const render = (state: CreditsState): string => renderToStaticMarkup(<CreditsView state={state} />);

describe("credits view", () => {
  test("shows the three windows (5 hours, 24 hours, 7 days) with what is left", () => {
    const parsed = parseCredits(wire);
    expect(parsed).not.toBeNull();
    const html = render({ kind: "ready", windows: parsed ?? [] });
    for (const label of ["Last 5 hours", "Last 24 hours", "Last 7 days"]) expect(html).toContain(label);
    expect(html).toContain("500 of 600");
    expect(html).toContain("1,200 of 1,500");
    expect(html).toContain("7,500 of 7,500");
  });

  test("says when credits free up for a window that has been used, and nothing for one that has not", () => {
    const html = render({ kind: "ready", windows: parseCredits(wire) ?? [] });
    expect(html).toContain(`More free up ${formatWhen("2026-01-01T15:00:00.000Z")}`);
    expect(html).toContain(`More free up ${formatWhen("2026-01-02T10:00:00.000Z")}`);
    expect(html.match(/More free up/g)).toHaveLength(2);
    expect(html).toContain("Nothing used");
  });

  test("each window is a labelled meter with a text value, not colour alone", () => {
    const html = render({ kind: "ready", windows: parseCredits(wire) ?? [] });
    expect(html.match(/role="meter"/g)).toHaveLength(3);
    expect(html).toMatch(/role="meter"[^>]*aria-valuenow="500"/);
    expect(html).toMatch(/aria-valuemax="600"/);
    expect(html).toMatch(/aria-label="Last 5 hours: 500 of 600 credits left"/);
  });

  test("a rolling window is explained in plain words", () => {
    expect(render({ kind: "ready", windows: [] })).toContain("Credits come back as your earlier work ages out of each window.");
  });

  test("loading and failed states are announced", () => {
    expect(render({ kind: "loading" })).toContain('role="status"');
    expect(render({ kind: "failed", message: "Please try again." })).toContain('role="alert"');
  });

  test("a response that is not the contract is refused rather than shown", () => {
    expect(parseCredits({ windows: [{ name: "5h" }] })).toBeNull();
    expect(parseCredits(null)).toBeNull();
    expect(parseCredits({ windows: [{ name: "1y", used: 0, limit: 1, remaining: 1, oldestExpiresAt: null }] })).toBeNull();
  });
});

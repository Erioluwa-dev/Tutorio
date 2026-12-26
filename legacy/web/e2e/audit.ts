import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import type { Page } from "./playwright-types";

/** Cheap structural checks run on every screen; they flag problems, they do not replace a human review. */
export interface PageAudit {
  overflowX: boolean;
  h1Count: number;
  controlsWithoutName: string[];
  imagesWithoutAlt: number;
  /** Main landmark count: one per page. */
  mainCount: number;
}

export async function auditPage(page: Page): Promise<PageAudit> {
  return page.evaluate(() => {
    const visible = (el: Element): boolean => {
      const r = (el as HTMLElement).getBoundingClientRect();
      return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== "hidden";
    };
    const name = (el: Element): string => {
      const input = el as HTMLInputElement;
      const labelled = (input.labels?.length ?? 0) > 0;
      const aria = el.getAttribute("aria-label") || "";
      const by = el.getAttribute("aria-labelledby") || "";
      const text = el.textContent.trim();
      if (labelled || aria !== "" || by !== "") return "ok";
      return el.tagName === "BUTTON" || el.tagName === "A" ? (text === "" ? "" : "ok") : "";
    };
    const controls = [...document.querySelectorAll("input, select, textarea, button")].filter(
      // aria-hidden controls (e.g. a file input opened by a labelled button) are out of the accessibility tree, so they need no name.
      (el) => visible(el) && (el as HTMLInputElement).type !== "hidden" && el.closest('[aria-hidden="true"]') === null && name(el) === "",
    );
    return {
      overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
      h1Count: document.querySelectorAll("h1").length,
      controlsWithoutName: controls.map((el) => `${el.tagName.toLowerCase()}${el.id !== "" ? `#${el.id}` : ""}`),
      imagesWithoutAlt: [...document.querySelectorAll("img")].filter((i) => !i.hasAttribute("alt")).length,
      mainCount: document.querySelectorAll("main").length,
    };
  });
}

export interface AxeViolation {
  id: string;
  impact: "minor" | "moderate" | "serious" | "critical";
  help: string;
  nodes: number;
  /** First few CSS selectors, for fixing; no page text. */
  targets: string[];
}

export interface AxeResult {
  violations: AxeViolation[];
  /** Serious or critical: these fail the run. */
  blocking: number;
}

interface AxeGlobal {
  run(ctx: Document, opts: unknown): Promise<{ violations: { id: string; impact: AxeViolation["impact"] | null; help: string; nodes: { target: unknown[] }[] }[] }>;
}

const axeSource = readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");

/** axe-core (WCAG 2.0/2.1 A and AA rules) on the screen as it is now. Injected per page load; nothing is installed in the app. */
export async function axeScan(page: Page): Promise<AxeResult> {
  const loaded = await page.evaluate(() => "axe" in window);
  if (!loaded) await page.addScriptTag({ content: axeSource });
  const raw = await page.evaluate(async () => {
    const axe = (window as unknown as { axe: AxeGlobal }).axe;
    const r = await axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] } });
    return r.violations.map((v) => ({ id: v.id, impact: v.impact ?? "minor", help: v.help, nodes: v.nodes.length, targets: v.nodes.slice(0, 3).map((n) => String(n.target[0])) }));
  });
  const violations = raw as AxeViolation[];
  return { violations, blocking: violations.filter((v) => v.impact === "serious" || v.impact === "critical").length };
}

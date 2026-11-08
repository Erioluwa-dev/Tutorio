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
      (el) => visible(el) && (el as HTMLInputElement).type !== "hidden" && name(el) === "",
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

import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ReportMistake } from "./report-mistake";
import { FIRST_BUTTON, FIRST_FIELD, openSheet, restoreFocus, sheetKey, type FocusTarget, type SheetDialog } from "./sheet-focus";

/** A stand-in for document focus: each target records itself as the focused element. */
function focusWorld() {
  let focused: string | null = "page";
  const target = (name: string): FocusTarget & { name: string } => ({
    name,
    focus: () => {
      focused = name;
    },
  });
  return { target, focused: () => focused };
}

function fakeDialog(fields: Record<string, (FocusTarget & { name: string }) | null>): SheetDialog & { modal: boolean } {
  return {
    open: false,
    modal: false,
    showModal() {
      this.open = true;
      this.modal = true;
    },
    close() {
      this.open = false;
    },
    querySelector: (sel: string) => fields[sel] ?? null,
  };
}

describe("report sheet focus", () => {
  test("opening shows the dialog as a modal and moves focus to the first field", () => {
    const w = focusWorld();
    const trigger = w.target("trigger");
    trigger.focus();
    const dialog = fakeDialog({ [FIRST_FIELD]: w.target("first reason"), [FIRST_BUTTON]: w.target("close") });
    const opener = openSheet(dialog, trigger);
    expect(dialog.modal).toBe(true);
    expect(w.focused()).toBe("first reason");
    expect(opener).toBe(trigger);
  });

  test("with no field (the thanks state), focus goes to the first button instead", () => {
    const w = focusWorld();
    const dialog = fakeDialog({ [FIRST_FIELD]: null, [FIRST_BUTTON]: w.target("close") });
    openSheet(dialog, null);
    expect(w.focused()).toBe("close");
  });

  test("Escape closes an open sheet and other keys do nothing", () => {
    const dialog = fakeDialog({});
    dialog.showModal();
    expect(sheetKey("Enter", dialog)).toBe(false);
    expect(dialog.open).toBe(true);
    expect(sheetKey("Escape", dialog)).toBe(true);
    expect(dialog.open).toBe(false);
    expect(sheetKey("Escape", dialog)).toBe(false);
  });

  test("closing gives focus back to the trigger, or to the thanks line once the trigger is gone", () => {
    const w = focusWorld();
    const trigger = w.target("trigger");
    const dialog = fakeDialog({ [FIRST_FIELD]: w.target("first reason") });
    const opener = openSheet(dialog, trigger);
    sheetKey("Escape", dialog);
    restoreFocus(opener);
    expect(w.focused()).toBe("trigger");
    openSheet(dialog, trigger);
    dialog.close();
    restoreFocus(opener, w.target("thanks line"));
    expect(w.focused()).toBe("thanks line");
  });
});

describe("report sheet markup", () => {
  const html = renderToStaticMarkup(<ReportMistake target={{ kind: "teaching", sessionId: "s1", conceptId: "k1" }} />);

  test("the trigger is a quiet small button that says it opens a dialog", () => {
    expect(html).toMatch(/<button type="button" class="btn btn-quiet btn-sm report-trigger" aria-haspopup="dialog">Report a mistake<\/button>/);
  });

  test("the dialog is named by its heading and described by its intro", () => {
    const m = html.match(/<dialog class="report-sheet" aria-labelledby="([^"]+)" aria-describedby="([^"]+)"/);
    expect(m).not.toBeNull();
    expect(html).toContain(`<h2 id="${m?.[1] ?? ""}">Report a mistake</h2>`);
    expect(html).toContain(`id="${m?.[2] ?? ""}" class="report-sheet-intro"`);
    expect(html).toContain('aria-label="Close"');
  });

  test("the reasons are a labelled radio group, required, with Cancel and Send", () => {
    const m = html.match(/<fieldset role="radiogroup" aria-labelledby="([^"]+)"><legend id="([^"]+)">What is the problem\?<\/legend>/);
    expect(m?.[1]).toBe(m?.[2]);
    expect(html.match(/type="radio"[^>]*required/g)).toHaveLength(3);
    expect(html).toMatch(/class="btn btn-secondary"[^>]*>Cancel<\/button>/);
    expect(html).toMatch(/type="submit" class="btn btn-primary" disabled="">Send report<\/button>/);
  });
});

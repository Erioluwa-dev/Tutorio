// Focus handling for the report sheet (V-003), kept free of React and the DOM types so it can be unit-tested with plain objects.

export interface FocusTarget {
  focus(): void;
}

/** The parts of an HTMLDialogElement the sheet uses. */
export interface SheetDialog {
  open: boolean;
  showModal(): void;
  close(): void;
  querySelector(selectors: string): FocusTarget | null;
}

/** Where focus lands when the sheet opens: the first field of the form, else the first enabled button. */
export const FIRST_FIELD = "[data-sheet-start]:not(:disabled), input:not(:disabled), textarea:not(:disabled)";
export const FIRST_BUTTON = "button:not(:disabled)";

/** Opens the dialog as a modal and moves focus into it. Returns the element to give focus back to on close. */
export function openSheet(dialog: SheetDialog, opener: FocusTarget | null): FocusTarget | null {
  if (!dialog.open) dialog.showModal();
  (dialog.querySelector(FIRST_FIELD) ?? dialog.querySelector(FIRST_BUTTON))?.focus();
  return opener;
}

/** Escape closes an open sheet. Returns true when the key was handled, so the caller can stop the browser default. */
export function sheetKey(key: string, dialog: SheetDialog): boolean {
  if (key !== "Escape" || !dialog.open) return false;
  dialog.close();
  return true;
}

/** Gives focus back after the sheet has closed: to `fallback` (the thanks line) when the opener is gone, else to the opener. */
export function restoreFocus(opener: FocusTarget | null, fallback: FocusTarget | null = null): void {
  (fallback ?? opener)?.focus();
}

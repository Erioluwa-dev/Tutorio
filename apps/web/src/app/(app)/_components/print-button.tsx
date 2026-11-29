"use client";

/** Print. `icon` renders the 44px icon-only button used in the study-notes top bar. */
export function PrintButton({ icon = false }: { icon?: boolean }) {
  const print = (): void => {
    window.print();
  };
  if (icon) {
    return (
      <button type="button" className="icon-btn no-print" aria-label="Print notes" onClick={print}>
        <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M7 9V4h10v5" />
          <path d="M7 17H5a1 1 0 0 1-1-1v-5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v5a1 1 0 0 1-1 1h-2" />
          <path d="M7 14h10v6H7z" />
        </svg>
      </button>
    );
  }
  return (
    <button type="button" className="secondary no-print" onClick={print}>
      Print
    </button>
  );
}

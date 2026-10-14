"use client";

export function PrintButton() {
  const print = (): void => {
    window.print();
  };
  return (
    <button type="button" className="secondary no-print" onClick={print}>
      Print
    </button>
  );
}

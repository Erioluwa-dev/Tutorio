import Link from "next/link";
import type { ReactNode } from "react";

export interface Crumb {
  label: string;
  href?: string;
}

/** Where you are, as links back up. The last crumb is the current page and is not a link. */
export function Breadcrumbs({ items }: { items: Crumb[] }) {
  return (
    <nav aria-label="Breadcrumb" className="crumbs">
      <ol>
        {items.map((c, i) => (
          <li key={`${String(i)}:${c.label}`} aria-current={c.href === undefined ? "page" : undefined}>
            {c.href === undefined ? c.label : <Link href={c.href}>{c.label}</Link>}
          </li>
        ))}
      </ol>
    </nav>
  );
}

/** A labelled progress bar; the numbers are always in text, so the bar is a bonus rather than the message. */
export function ProgressMeter({ value, max, label, children }: { value: number; max: number; label: string; children?: ReactNode }) {
  const pct = max <= 0 ? 0 : Math.round((value / max) * 100);
  return (
    <div>
      <div className="meter" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={max} aria-valuenow={value} aria-valuetext={`${String(value)} of ${String(max)}`}>
        <span style={{ width: `${String(pct)}%` }} />
      </div>
      {children}
    </div>
  );
}

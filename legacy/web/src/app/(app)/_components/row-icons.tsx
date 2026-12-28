import Link from "next/link";

/**
 * Line icons for row links, tiles and icon buttons. Always decorative: the text beside them, or the button's aria-label,
 * carries the meaning, so every icon is aria-hidden.
 */
const PATHS = {
  back: ["m15 6-6 6 6 6"],
  chevron: ["m9 6 6 6-6 6"],
  review: ["M3 12a9 9 0 1 0 3-6.7", "M3 4v5h5"],
  play: ["M7 5v14l11-7z"],
  book: ["M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2z", "M4 19V5"],
  file: ["M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z", "M14 3v6h6"],
  upload: ["M12 16V4", "m6 10 6-6 6 6", "M4 20h16"],
  calendar: ["M4 5h16v14H4z", "M4 10h16", "M9 5v14"],
  plus: ["M12 5v14", "M5 12h14"],
  check: ["m5 12 5 5 9-10"],
  close: ["M6 6l12 12", "M18 6 6 18"],
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name, className }: { name: IconName; className?: string }) {
  return (
    <svg className={className} aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      {PATHS[name].map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  );
}

/** The 44px round back button at the top of a page. */
export function BackButton({ href, label }: { href: string; label: string }) {
  return (
    <Link href={href} className="icon-btn" aria-label={label}>
      <Icon name="back" />
    </Link>
  );
}

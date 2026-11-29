// Plain module (not "use client") so server pages can call these; the client component lives in timezone-cookie.tsx.
export const TZ_COOKIE = "tz-offset";

/** Minutes ahead of UTC from the cookie value, or 0 when missing or out of the range real time zones use. */
export function parseTzOffset(raw: string | undefined): number {
  if (raw === undefined) return 0;
  const n = Number.parseInt(raw, 10);
  return Number.isInteger(n) && n >= -840 && n <= 840 ? n : 0;
}

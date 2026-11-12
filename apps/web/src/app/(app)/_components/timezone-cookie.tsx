"use client";

import { useEffect } from "react";

export const TZ_COOKIE = "tz-offset";

/**
 * Tells the server where the learner's day starts, so the streak and daily goal roll over at their midnight, not UTC's.
 * The value is minutes ahead of UTC; it carries no identity and is only read to bucket days.
 */
export function TimezoneCookie() {
  useEffect(() => {
    const offset = -new Date().getTimezoneOffset();
    document.cookie = `${TZ_COOKIE}=${String(offset)}; path=/; max-age=31536000; samesite=lax`;
  }, []);
  return null;
}

/** Minutes ahead of UTC from the cookie value, or 0 when missing or out of the range real time zones use. */
export function parseTzOffset(raw: string | undefined): number {
  if (raw === undefined) return 0;
  const n = Number.parseInt(raw, 10);
  return Number.isInteger(n) && n >= -840 && n <= 840 ? n : 0;
}

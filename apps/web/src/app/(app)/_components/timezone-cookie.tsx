"use client";

import { useEffect } from "react";
import { TZ_COOKIE } from "./tz-offset";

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


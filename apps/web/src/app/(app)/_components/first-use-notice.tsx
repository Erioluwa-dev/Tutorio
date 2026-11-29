"use client";

import { useEffect, useState } from "react";
import { AI_SIGNUP_TEXT } from "@tutorio/core";

export const AI_NOTICE_STORAGE_KEY = "tutorio.aiNoticeDismissed";

/** Storage can be missing or throw (private windows, blocked site data), so every access is guarded. */
export function readDismissed(storage: Pick<Storage, "getItem"> | undefined): boolean {
  try {
    return storage?.getItem(AI_NOTICE_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

export function writeDismissed(storage: Pick<Storage, "setItem"> | undefined): void {
  try {
    storage?.setItem(AI_NOTICE_STORAGE_KEY, "1");
  } catch {
    // Without storage the notice returns next visit; nothing else depends on it.
  }
}

function browserStorage(): Storage | undefined {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

/** Shown on the dashboard until the student dismisses it. The page renders the same without storage. */
export function FirstUseNotice() {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    setVisible(!readDismissed(browserStorage()));
  }, []);
  if (!visible) return null;
  return (
    <aside className="notice first-use" aria-label="About Tutorio">
      <p>
        {AI_SIGNUP_TEXT} If something looks wrong, use <strong>Report a mistake</strong> under it.
      </p>
      <button
        type="button"
        className="btn btn-secondary btn-sm"
        onClick={() => {
          writeDismissed(browserStorage());
          setVisible(false);
        }}
      >
        Got it
      </button>
    </aside>
  );
}

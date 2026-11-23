"use client";

import { useEffect, useReducer, useSyncExternalStore } from "react";
import { usePathname } from "next/navigation";
import { isSynthesisSupported, readAloudReducer } from "@/lib/speech";
import { toSpeakableText } from "@/lib/speakable-text";

const subscribe = (): (() => void) => () => undefined;
const supportedNow = (): boolean => isSynthesisSupported(window);
const supportedOnServer = (): boolean => false;

/**
 * Play/stop for the given texts using the browser's speech synthesis. Code and formulas are skipped.
 * `icon` renders a 44px icon-only toggle: its name stays `label` and aria-pressed says whether it is reading.
 */
export function ReadAloudButton({ texts, label = "Read aloud", icon = false }: { texts: (string | null | undefined)[]; label?: string; icon?: boolean }) {
  const supported = useSyncExternalStore(subscribe, supportedNow, supportedOnServer);
  const [status, dispatch] = useReducer(readAloudReducer, "idle");
  const pathname = usePathname();

  // Stop on unmount and whenever the route changes.
  useEffect(
    () => () => {
      if (isSynthesisSupported(window)) window.speechSynthesis.cancel();
    },
    [pathname],
  );

  const speakable = toSpeakableText(...texts);
  if (!supported || speakable === "") return null;
  const speaking = status === "speaking";

  function toggle(): void {
    const synth = window.speechSynthesis;
    if (speaking) {
      synth.cancel();
      dispatch("stop");
      return;
    }
    synth.cancel();
    const utterance = new SpeechSynthesisUtterance(speakable);
    utterance.lang = document.documentElement.lang || navigator.language || "en-US";
    utterance.onend = () => {
      dispatch("end");
    };
    utterance.onerror = () => {
      dispatch("error");
    };
    dispatch("play");
    synth.speak(utterance);
  }

  if (icon) {
    return (
      <span className="read-aloud-icon no-print">
        <button type="button" className="icon-btn" aria-label={label} aria-pressed={speaking} onClick={toggle}>
          <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            {speaking ? (
              <path d="M7 7h10v10H7z" />
            ) : (
              <>
                <path d="M11 5 6 9H3v6h3l5 4z" />
                <path d="M15.5 8.5a5 5 0 0 1 0 7" />
              </>
            )}
          </svg>
        </button>
        <span role="status" aria-live="polite" className="sr-only">
          {speaking ? "Reading aloud." : ""}
        </span>
      </span>
    );
  }

  return (
    <div className="no-print">
      <button type="button" className="secondary" aria-pressed={speaking} onClick={toggle}>
        {speaking ? "Stop reading" : label}
      </button>
      <span role="status" aria-live="polite" className="muted">
        {speaking ? " Reading aloud." : ""}
      </span>
    </div>
  );
}

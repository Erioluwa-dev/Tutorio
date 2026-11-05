"use client";

import { useEffect, useReducer, useSyncExternalStore } from "react";
import { usePathname } from "next/navigation";
import { isSynthesisSupported, readAloudReducer } from "@/lib/speech";
import { toSpeakableText } from "@/lib/speakable-text";

const subscribe = (): (() => void) => () => undefined;
const supportedNow = (): boolean => isSynthesisSupported(window);
const supportedOnServer = (): boolean => false;

/** Play/stop for the given texts using the browser's speech synthesis. Code and formulas are skipped. */
export function ReadAloudButton({ texts, label = "Read aloud" }: { texts: (string | null | undefined)[]; label?: string }) {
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

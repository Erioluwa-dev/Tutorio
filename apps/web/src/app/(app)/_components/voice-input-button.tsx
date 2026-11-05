"use client";

import { useEffect, useReducer, useRef, useSyncExternalStore } from "react";
import {
  appendTranscript,
  collectTranscript,
  getRecognitionCtor,
  initialVoiceState,
  voiceReducer,
  type RecognitionLike,
} from "@/lib/speech";

const subscribe = (): (() => void) => () => undefined;
const supportedNow = (): boolean => getRecognitionCtor(window) !== null;
const supportedOnServer = (): boolean => false;

/** Puts text in an uncontrolled input/textarea the way typing would, so forms and listeners see it. */
function writeToField(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

/**
 * Dictation for a text answer. Recognition runs in the browser; no audio is recorded or uploaded by us.
 * Final text is appended to the target field so the student can edit it before submitting.
 */
export function VoiceInputButton({ targetId }: { targetId: string }) {
  const supported = useSyncExternalStore(subscribe, supportedNow, supportedOnServer);
  const [state, dispatch] = useReducer(voiceReducer, initialVoiceState);
  const recognition = useRef<RecognitionLike | null>(null);

  useEffect(
    () => () => {
      recognition.current?.abort();
      recognition.current = null;
    },
    [],
  );

  if (!supported) return null;

  const listening = state.status === "listening";

  function start(): void {
    const Ctor = getRecognitionCtor(window);
    if (!Ctor) return;
    const rec = new Ctor();
    rec.continuous = true;
    rec.interimResults = true;
    rec.lang = document.documentElement.lang || navigator.language || "en-US";
    rec.onresult = (event) => {
      const { final, interim } = collectTranscript(event);
      if (final !== "") {
        const field = document.getElementById(targetId);
        if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) {
          const max = field.maxLength >= 0 ? field.maxLength : undefined;
          writeToField(field, appendTranscript(field.value, final, max));
        }
        dispatch({ type: "final" });
      }
      dispatch({ type: "interim", text: interim });
    };
    rec.onerror = (event) => {
      dispatch({ type: "error", code: event.error });
    };
    rec.onend = () => {
      if (recognition.current === rec) recognition.current = null;
      dispatch({ type: "end" });
    };
    recognition.current = rec;
    dispatch({ type: "start" });
    try {
      rec.start();
    } catch {
      recognition.current = null;
      dispatch({ type: "error", code: "unknown" });
    }
  }

  function toggle(): void {
    if (listening) {
      recognition.current?.stop();
      dispatch({ type: "stop" });
    } else {
      start();
    }
  }

  return (
    <div className="voice-input no-print">
      <button type="button" className="secondary" aria-pressed={listening} onClick={toggle}>
        {listening ? "Stop dictating" : "Dictate answer"}
      </button>{" "}
      <span role="status" aria-live="polite" className={state.status === "error" ? "error" : "muted"}>
        {listening
          ? state.interim !== ""
            ? `Listening: ${state.interim}`
            : "Listening. Speak your answer."
          : (state.message ?? "")}
      </span>
    </div>
  );
}

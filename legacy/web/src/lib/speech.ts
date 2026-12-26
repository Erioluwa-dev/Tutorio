/** Pure helpers and state transitions for browser speech features (voice input and read-aloud). */

export interface RecognitionResultLike {
  readonly isFinal: boolean;
  readonly 0: { readonly transcript: string };
}
export interface RecognitionEventLike {
  readonly resultIndex: number;
  readonly results: { readonly length: number; readonly [index: number]: RecognitionResultLike };
}
export interface RecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: RecognitionEventLike) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
export type RecognitionCtor = new () => RecognitionLike;

export interface SpeechWindowLike {
  SpeechRecognition?: unknown;
  webkitSpeechRecognition?: unknown;
  speechSynthesis?: unknown;
  SpeechSynthesisUtterance?: unknown;
}

export function getRecognitionCtor(win: SpeechWindowLike | undefined): RecognitionCtor | null {
  const ctor = win?.SpeechRecognition ?? win?.webkitSpeechRecognition;
  return typeof ctor === "function" ? (ctor as RecognitionCtor) : null;
}

export function isSynthesisSupported(win: SpeechWindowLike | undefined): boolean {
  return !!win && !!win.speechSynthesis && typeof win.SpeechSynthesisUtterance === "function";
}

export type VoiceStatus = "idle" | "listening" | "error";
export interface VoiceState {
  status: VoiceStatus;
  interim: string;
  message: string | null;
}
export type VoiceEvent =
  | { type: "start" }
  | { type: "interim"; text: string }
  | { type: "final" }
  | { type: "error"; code: string }
  | { type: "end" }
  | { type: "stop" };

export const initialVoiceState: VoiceState = { status: "idle", interim: "", message: null };

export function voiceErrorMessage(code: string): string | null {
  switch (code) {
    case "not-allowed":
    case "service-not-allowed":
      return "Microphone access was blocked. Allow it in your browser settings, or type your answer.";
    case "no-speech":
      return "I did not hear anything. Try again, or type your answer.";
    case "audio-capture":
      return "No microphone was found. You can type your answer instead.";
    case "network":
      return "Voice input needs a network connection right now. You can type your answer instead.";
    case "aborted":
      return null;
    default:
      return "Voice input did not work. You can type your answer instead.";
  }
}

export function voiceReducer(state: VoiceState, event: VoiceEvent): VoiceState {
  switch (event.type) {
    case "start":
      return { status: "listening", interim: "", message: null };
    case "interim":
      return state.status === "listening" ? { ...state, interim: event.text } : state;
    case "final":
      return { ...state, interim: "" };
    case "error": {
      const message = voiceErrorMessage(event.code);
      return message === null ? { ...state, status: "idle", interim: "" } : { status: "error", interim: "", message };
    }
    case "stop":
      return state.status === "listening" ? { ...state, status: "idle", interim: "" } : state;
    case "end":
      // An error message stays visible after the recogniser ends itself.
      return state.status === "error" ? { ...state, interim: "" } : { status: "idle", interim: "", message: null };
  }
}

/** Splits recogniser results into newly final text and the current interim text. */
export function collectTranscript(event: RecognitionEventLike): { final: string; interim: string } {
  let final = "";
  let interim = "";
  for (let i = event.resultIndex; i < event.results.length; i++) {
    const result = event.results[i];
    if (!result) continue;
    if (result.isFinal) final += result[0].transcript;
    else interim += result[0].transcript;
  }
  return { final: final.trim(), interim: interim.trim() };
}

/** Appends dictated text to what is already typed, respecting maxLength. */
export function appendTranscript(existing: string, addition: string, maxLength?: number): string {
  const text = addition.trim();
  if (text === "") return existing;
  const joined = existing === "" || /\s$/.test(existing) ? existing + text : `${existing} ${text}`;
  return maxLength !== undefined && joined.length > maxLength ? joined.slice(0, maxLength) : joined;
}

export type ReadAloudStatus = "idle" | "speaking";
export type ReadAloudEvent = "play" | "stop" | "end" | "error";
export function readAloudReducer(_state: ReadAloudStatus, event: ReadAloudEvent): ReadAloudStatus {
  return event === "play" ? "speaking" : "idle";
}

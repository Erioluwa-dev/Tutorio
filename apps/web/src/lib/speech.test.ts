import { describe, expect, test } from "bun:test";
import {
  appendTranscript,
  collectTranscript,
  getRecognitionCtor,
  initialVoiceState,
  isSynthesisSupported,
  readAloudReducer,
  type RecognitionCtor,
  voiceErrorMessage,
  voiceReducer,
} from "./speech";

describe("feature detection", () => {
  test("recognition prefers the standard name then webkit", () => {
    const A = function A() {};
    const B = function B() {};
    expect(getRecognitionCtor({ SpeechRecognition: A, webkitSpeechRecognition: B })).toBe(A as unknown as RecognitionCtor);
    expect(getRecognitionCtor({ webkitSpeechRecognition: B })).toBe(B as unknown as RecognitionCtor);
    expect(getRecognitionCtor({})).toBeNull();
    expect(getRecognitionCtor(undefined)).toBeNull();
  });
  test("synthesis needs both speechSynthesis and the utterance class", () => {
    expect(isSynthesisSupported({ speechSynthesis: {}, SpeechSynthesisUtterance: () => undefined })).toBe(true);
    expect(isSynthesisSupported({ speechSynthesis: {} })).toBe(false);
    expect(isSynthesisSupported(undefined)).toBe(false);
  });
});

describe("voiceReducer", () => {
  test("start, interim, final, stop", () => {
    let s = voiceReducer(initialVoiceState, { type: "start" });
    expect(s.status).toBe("listening");
    s = voiceReducer(s, { type: "interim", text: "hel" });
    expect(s.interim).toBe("hel");
    s = voiceReducer(s, { type: "final" });
    expect(s.interim).toBe("");
    s = voiceReducer(s, { type: "stop" });
    expect(s.status).toBe("idle");
  });
  test("errors keep their message through end", () => {
    let s = voiceReducer(voiceReducer(initialVoiceState, { type: "start" }), { type: "error", code: "not-allowed" });
    expect(s.status).toBe("error");
    s = voiceReducer(s, { type: "end" });
    expect(s.message).toContain("Microphone");
  });
  test("aborted is silent and end resets", () => {
    const s = voiceReducer(voiceReducer(initialVoiceState, { type: "start" }), { type: "error", code: "aborted" });
    expect(s.message).toBeNull();
    expect(voiceReducer({ status: "listening", interim: "x", message: null }, { type: "end" })).toEqual(initialVoiceState);
  });
  test("messages for known codes", () => {
    for (const code of ["no-speech", "network", "audio-capture", "weird"]) expect(voiceErrorMessage(code)).toBeTruthy();
  });
});

describe("transcripts", () => {
  test("collectTranscript splits final and interim", () => {
    const results = [
      { isFinal: true, 0: { transcript: "old " } },
      { isFinal: true, 0: { transcript: "hello " } },
      { isFinal: false, 0: { transcript: "wor" } },
    ];
    expect(collectTranscript({ resultIndex: 1, results })).toEqual({ final: "hello", interim: "wor" });
  });
  test("appendTranscript spaces and caps", () => {
    expect(appendTranscript("", " hi ")).toBe("hi");
    expect(appendTranscript("a", "b")).toBe("a b");
    expect(appendTranscript("a ", "b")).toBe("a b");
    expect(appendTranscript("a", "")).toBe("a");
    expect(appendTranscript("abc", "defgh", 6)).toBe("abc de");
  });
});

describe("readAloudReducer", () => {
  test("transitions", () => {
    expect(readAloudReducer("idle", "play")).toBe("speaking");
    for (const e of ["stop", "end", "error"] as const) expect(readAloudReducer("speaking", e)).toBe("idle");
  });
});

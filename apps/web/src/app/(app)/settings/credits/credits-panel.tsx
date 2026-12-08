"use client";

import { useEffect, useState } from "react";
import { CreditsView, parseCredits, type CreditsState } from "./credits-view";

const UNAVAILABLE = "We couldn't load your credits just now. Please try again in a moment.";

/** Loads GET /api/credits for the signed-in student and shows the three windows. Aborts the request if the page is left. */
export function CreditsPanel() {
  const [state, setState] = useState<CreditsState>({ kind: "loading" });
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/credits", { signal: controller.signal, cache: "no-store" })
      .then(async (res) => {
        if (!res.ok) {
          setState({ kind: "failed", message: res.status === 401 ? "Sign in to see your credits." : UNAVAILABLE });
          return;
        }
        const windows = parseCredits(await res.json());
        setState(windows === null ? { kind: "failed", message: UNAVAILABLE } : { kind: "ready", windows });
      })
      .catch((error: unknown) => {
        if (error instanceof DOMException && error.name === "AbortError") return;
        setState({ kind: "failed", message: UNAVAILABLE });
      });
    return () => {
      controller.abort();
    };
  }, []);
  return <CreditsView state={state} />;
}

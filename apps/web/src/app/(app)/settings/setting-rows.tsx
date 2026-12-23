"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { authClient } from "@/lib/auth-client";
import { clearOfflineCachesInBrowser } from "@/lib/offline-cache";
import { useTheme } from "../_components/theme-toggle";

/** The theme as a settings row: the same light/dark flip as the top-bar toggle, and it stays in step with it. */
export function ThemeRow() {
  const [state, toggle] = useTheme();
  const value = state === null ? "" : state.theme === "dark" ? "Dark" : "Light";
  return (
    <button
      type="button"
      className="me-row"
      onClick={toggle}
      aria-label={state === null ? "Theme" : `Theme: ${value}. Switch to ${state.theme === "dark" ? "light" : "dark"}`}
    >
      <span className="me-row-label">
        Theme
        {state !== null && !state.chosen && <span className="me-row-note">Following your device</span>}
      </span>
      <span className="me-row-value">{value}</span>
    </button>
  );
}

/** Sign out as a danger-styled row. Same call and redirect as the dashboard's sign-out button. */
export function SignOutRow() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onClick() {
    setError(null);
    setBusy(true);
    try {
      const { error: authError } = await authClient.signOut();
      if (authError) {
        setError(authError.message ?? "Could not sign out.");
        return;
      }
      // P-003: a shared phone keeps none of this student's saved notes.
      await clearOfflineCachesInBrowser();
      router.push("/sign-in");
      router.refresh();
    } catch {
      setError("Network error. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button type="button" className="me-row me-row-danger" disabled={busy} onClick={() => void onClick()}>
        <span className="me-row-label">{busy ? "Signing out…" : "Sign out"}</span>
      </button>
      {error && (
        <p role="alert" className="error me-row-error">
          {error}
        </p>
      )}
    </>
  );
}

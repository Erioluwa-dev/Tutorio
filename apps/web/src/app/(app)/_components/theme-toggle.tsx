"use client";

import { useEffect, useState } from "react";

export type Theme = "light" | "dark";

const STORAGE_KEY = "tutorio-theme";

/** The theme on screen, and whether the learner picked it (true) or the OS decides (false). */
export interface ThemeState {
  theme: Theme;
  chosen: boolean;
}

function readTheme(): ThemeState {
  const chosen = document.documentElement.dataset.theme;
  if (chosen === "light" || chosen === "dark") return { theme: chosen, chosen: true };
  return { theme: window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light", chosen: false };
}

/** Flips between light and dark and remembers the choice on this device. */
function flipTheme(): void {
  const next: Theme = readTheme().theme === "dark" ? "light" : "dark";
  document.documentElement.dataset.theme = next;
  try {
    localStorage.setItem(STORAGE_KEY, next);
  } catch {
    // Storage is blocked (private window); the theme still applies for this page view.
  }
}

/**
 * The current theme (null until mounted: the server cannot know the OS theme) and a toggle.
 * Every control using it follows <html data-theme>, so the top-bar toggle and the Me page row stay in step.
 */
export function useTheme(): [ThemeState | null, () => void] {
  const [state, setState] = useState<ThemeState | null>(null);
  useEffect(() => {
    const sync = () => {
      setState(readTheme());
    };
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => {
      observer.disconnect();
    };
  }, []);
  return [state, flipTheme];
}

/** Flips between light and dark. Until clicked, the OS setting decides; after, the choice is remembered on this device. */
export function ThemeToggle() {
  const [state, toggle] = useTheme();

  // The server cannot know the OS theme, so render a neutral placeholder until mounted rather than a wrong label.
  if (state === null) return <span className="theme-toggle-placeholder" aria-hidden="true" />;
  const label = state.theme === "dark" ? "Switch to light theme" : "Switch to dark theme";
  return (
    <button type="button" className="icon-btn theme-toggle" onClick={toggle} aria-label={label} title={label}>
      <span aria-hidden="true">{state.theme === "dark" ? "☀" : "☾"}</span>
    </button>
  );
}

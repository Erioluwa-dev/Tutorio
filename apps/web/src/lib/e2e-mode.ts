import type { Provider } from "@tutorio/ai";
import type { Db } from "@tutorio/db";

/**
 * The browser run-through (Q-005) runs the real app against an in-process database and a fake model provider.
 * It is on only when TUTORIO_E2E_FAKE=1, no DATABASE_URL is set, AND NODE_ENV is not "production". A deployment
 * always has a database URL and runs `next start` or a hosted build with NODE_ENV=production, so a stray variable
 * cannot switch it into this mode; the walkthrough therefore runs against `next dev`.
 */
export function isE2E(env: Record<string, string | undefined> = process.env): boolean {
  return env["TUTORIO_E2E_FAKE"] === "1" && (env["DATABASE_URL"] ?? "") === "" && env["NODE_ENV"] !== "production";
}

/**
 * What the bootstrap prepared. It lives on `globalThis` because Next may load a module once per route bundle, and
 * every bundle must see the same in-process database. This file stays light on purpose: production code imports it,
 * and the heavy parts (PGlite, the fake providers, the seed) are only imported by `e2e.ts`, which instrumentation loads
 * in run-through mode.
 */
export interface E2EState {
  db: Db;
  providers: Provider[];
}
const KEY = "__tutorioE2E";

export function setE2EState(state: E2EState): void {
  (globalThis as unknown as Record<string, E2EState | undefined>)[KEY] = state;
}

export function e2eState(): E2EState {
  const state = (globalThis as unknown as Record<string, E2EState | undefined>)[KEY];
  if (state === undefined) throw new Error("The run-through database is not ready: instrumentation did not run");
  return state;
}

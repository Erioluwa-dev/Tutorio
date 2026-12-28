// Stands in for ./e2e in production builds (see next.config.ts), so the in-process database and the fake providers
// are neither bundled nor traced into the server output. The run-through mode refuses to run in production anyway.
export function bootstrapE2E(): Promise<void> {
  return Promise.reject(new Error("The browser run-through mode is not part of production builds"));
}

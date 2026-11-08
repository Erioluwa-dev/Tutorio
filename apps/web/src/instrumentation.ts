// Runs once when the server starts. It does nothing unless the browser run-through mode is on (see lib/e2e-mode.ts).
export async function register(): Promise<void> {
  if (process.env["NEXT_RUNTIME"] !== "nodejs") return;
  const { isE2E } = await import("./lib/e2e-mode");
  if (!isE2E()) return;
  const { bootstrapE2E } = await import("@/lib/e2e");
  await bootstrapE2E();
}

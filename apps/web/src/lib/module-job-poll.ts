import type { Outcome } from "./learning-actions";
import type { JobStatus } from "./module-actions";

/** Stops on a terminal job, a status that cannot be read, or navigation away from the button. */
export async function waitForModuleJob(
  readStatus: () => Promise<Outcome<JobStatus>>,
  hasLeft: () => boolean,
  wait: () => Promise<void>,
): Promise<"succeeded" | "failed" | "cancelled" | "unavailable" | "left"> {
  for (;;) {
    await wait();
    if (hasLeft()) return "left";
    try {
      const result = await readStatus();
      if (hasLeft()) return "left";
      if (!result.ok) return "unavailable";
      const { status } = result.value;
      if (status !== "queued" && status !== "running") return status;
    } catch {
      return hasLeft() ? "left" : "unavailable";
    }
  }
}

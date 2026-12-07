// Decides when a tool part counts as failed. The vendored rows only looked at `output.success === false`,
// so `output-error` and non-zero Bash exits rendered like successes.

export interface ToolFailure {
  failed: boolean
  /** Short plain-language reason for the row, e.g. "exit 2". Empty when there is nothing useful to add. */
  reason: string
}

const OK: ToolFailure = { failed: false, reason: "" }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}

/** Bash results come back as `{ exitCode }` or `{ exit_code }`; strings carry no code. */
export function bashExitCode(output: unknown): number | undefined {
  if (!isRecord(output)) return undefined
  const code = output["exitCode"] ?? output["exit_code"]
  return typeof code === "number" ? code : undefined
}

export function getToolFailure(part: unknown): ToolFailure {
  if (!isRecord(part)) return OK
  if (part["state"] === "output-error") return { failed: true, reason: "" }
  if (part["state"] !== "output-available") return OK
  const output = part["output"]
  if (part["type"] === "tool-Bash") {
    const code = bashExitCode(output)
    if (code !== undefined && code !== 0) return { failed: true, reason: `exit ${String(code)}` }
  }
  if (isRecord(output) && output["success"] === false) return { failed: true, reason: "" }
  return OK
}

/** Row text for a failed Bash command, e.g. "Command failed (exit 2)". */
export function commandFailedLabel(failure: ToolFailure | undefined): string {
  return failure?.reason ? `Command failed (${failure.reason})` : "Command failed"
}

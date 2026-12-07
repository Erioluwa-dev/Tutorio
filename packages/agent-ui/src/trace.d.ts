// Types for `@tutorio/agent-ui/trace`. Hand-written so a strict consumer type-checks this entry without following the
// vendored chat sources it renders (they are checked by this package's own tsconfig). Keep in step with src/tutorio/trace.tsx.
import type { JSX } from "react"

export interface TraceRow {
  seq: number
  runId: string
  parentId: string | null
  kind: string
  stage: string
  state: "pending" | "running" | "succeeded" | "failed" | "paused"
  counts: { done: number; total: number; passed?: number | undefined; failed?: number | undefined }
  startedAt: string
  finishedAt: string | null
}

export function RawTrace(props: { rows: readonly TraceRow[] }): JSX.Element

import type { ReactNode } from "react"
import { AlertCircle, Check, Loader2 } from "lucide-react"

export type StudentStepStatus = "pending" | "streaming" | "success" | "error"

export interface StudentStepProps {
  /** Shown once the step has finished; a spinner replaces it while the step is running. */
  icon: ReactNode
  title: string
  detail: string
  status: StudentStepStatus
}

/** One plain-language step row for students: no tool names or arguments, state shown by text and icon, not colour alone. */
export function StudentStep({ icon, title, detail, status }: StudentStepProps) {
  const running = status === "pending" || status === "streaming"
  const failed = status === "error"
  const state = running ? "running" : failed ? "error" : "done"
  return (
    <div className="an-student-step" data-an-state={state}>
      <span className="an-student-step-icon" aria-hidden="true">
        {running ? <Loader2 size={16} className="an-spin" /> : failed ? <AlertCircle size={16} /> : icon}
      </span>
      <div className="an-student-step-text">
        <strong>{title}</strong>
        <span>{detail}</span>
      </div>
      <span className="an-student-step-state">
        {running ? "Working" : failed ? <><AlertCircle size={14} aria-hidden="true" /> Failed</> : <><Check size={14} aria-hidden="true" /> Done</>}
      </span>
    </div>
  )
}

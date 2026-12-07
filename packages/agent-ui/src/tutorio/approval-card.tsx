import type { ReactNode } from "react"

export interface ApprovalAction {
  label: string
  onClick: () => void
}

export interface ApprovalCardProps {
  title: string
  body?: ReactNode
  primary: ApprovalAction
  secondary?: ApprovalAction
  /** Disables both actions, e.g. while a check is still running. Pair it with a body line saying why. */
  disabled?: boolean
}

/** Asks the learner to confirm a step. Colours come from the --an-* tokens so it follows light and dark. */
export function ApprovalCard({ title, body, primary, secondary, disabled = false }: ApprovalCardProps) {
  return (
    <div className="an-approval-card" role="group" aria-label={title} aria-disabled={disabled}>
      <p className="an-approval-title">{title}</p>
      {body ? <div className="an-approval-body">{body}</div> : null}
      <div className="an-approval-actions">
        {secondary ? (
          <button type="button" className="an-approval-secondary" disabled={disabled} onClick={secondary.onClick}>
            {secondary.label}
          </button>
        ) : null}
        <button type="button" className="an-approval-primary" disabled={disabled} onClick={primary.onClick}>
          {primary.label}
        </button>
      </div>
    </div>
  )
}

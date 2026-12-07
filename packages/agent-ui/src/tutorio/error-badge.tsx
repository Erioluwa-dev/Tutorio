import { AlertCircle } from "lucide-react"

/** Failure marker for tool rows: icon + words + colour, so it reads without colour. Colour is the --an-error-color token. */
export function ErrorBadge({ label = "Failed" }: { label?: string }) {
  return (
    <span className="an-tool-error" data-an-state="error" style={{ color: "var(--an-error-color, var(--an-diff-removed-text))", display: "inline-flex", alignItems: "center", gap: 4, fontWeight: 600, whiteSpace: "nowrap" }}>
      <AlertCircle size={14} aria-hidden="true" />
      {label}
    </span>
  )
}

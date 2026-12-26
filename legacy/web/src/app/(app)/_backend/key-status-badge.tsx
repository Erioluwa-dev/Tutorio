import { AI_NOTICE_VARIANTS, type KeyStatus } from "@tutorio/core";

/**
 * The answer status of a question (E-006, D-10) as text plus a symbol, so it never relies on colour alone. Plain
 * backend UI: the frontend restyles it later (V-005, V-010). A null status (authored and generated questions) shows
 * nothing.
 */
export const KEY_STATUS_LABELS: Record<KeyStatus, { symbol: string; text: string }> = {
  verified: { symbol: "✓", text: "Verified" },
  proposed: { symbol: "?", text: "Proposed" },
  unkeyed: { symbol: "–", text: "No answer yet" },
  disputed: { symbol: "!", text: "Disputed" },
};

export function KeyStatusBadge({ status }: { status: KeyStatus | null }) {
  if (status === null) return null;
  const label = KEY_STATUS_LABELS[status];
  return (
    <span className={`key-status key-status-${status}`}>
      <span aria-hidden="true">{label.symbol}</span> {label.text}
    </span>
  );
}

/** The stronger line under an item whose answer is not verified yet (`unkeyed`, `proposed`). */
export function UnverifiedKeyNotice({ status }: { status: KeyStatus | null }) {
  if (status !== "unkeyed" && status !== "proposed") return null;
  return <p className="ai-notice unverified">{AI_NOTICE_VARIANTS.unverified}</p>;
}

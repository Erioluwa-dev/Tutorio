import type { WorkingStep } from "@tutorio/core";

const VERDICT = {
  valid: { symbol: "✓", label: "Follows" },
  invalid: { symbol: "✕", label: "Does not follow" },
  unchecked: { symbol: "–", label: "Not checked" },
} as const;

/**
 * The student's working checked line by line (T-010): a symbol and a text label per line, so the verdict never rests on
 * colour alone. The first line that does not follow is highlighted and named.
 */
export function WorkingSteps({ steps }: { steps: readonly WorkingStep[] }) {
  if (steps.length === 0) return null;
  const firstBad = steps.find((s) => s.verdict === "invalid") ?? null;
  return (
    <section className="working-steps" aria-labelledby="working-steps-heading">
      <h3 id="working-steps-heading">Your working, checked line by line</h3>
      <ol>
        {steps.map((s) => {
          const v = VERDICT[s.verdict];
          const first = firstBad !== null && s.line === firstBad.line;
          return (
            <li key={s.line} className={first ? `step-${s.verdict} step-first-bad` : `step-${s.verdict}`} aria-current={first ? "step" : undefined}>
              <span className="step-mark" aria-hidden="true">
                {v.symbol}
              </span>
              <span className="step-line">
                <span className="step-num">Line {s.line}</span>
                <code>{s.text}</code>
              </span>
              <span className="step-verdict">
                {v.label}
                {first ? " (first problem)" : ""}
              </span>
            </li>
          );
        })}
      </ol>
      {firstBad !== null && (
        <p className="step-note">
          Line {firstBad.line} doesn&apos;t follow from line {firstBad.from ?? firstBad.line - 1}.
        </p>
      )}
    </section>
  );
}

/**
 * The checked working on a feedback screen, when the view carries it. Each line's verdict is stored on the attempt (T-010),
 * but `FeedbackView` does not expose it yet, so this returns null until the service adds a `working` field.
 */
export function workingOf(view: object): WorkingStep[] | null {
  if (!("working" in view) || !Array.isArray(view.working)) return null;
  const steps = (view.working as unknown[]).filter(
    (s): s is WorkingStep =>
      typeof s === "object" && s !== null && "line" in s && "text" in s && "verdict" in s && typeof s.line === "number" && typeof s.text === "string" && (s.verdict === "valid" || s.verdict === "invalid" || s.verdict === "unchecked"),
  );
  return steps.length === 0 ? null : steps;
}

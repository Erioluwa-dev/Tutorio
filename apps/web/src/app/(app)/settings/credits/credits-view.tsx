import { z } from "zod";
import { formatWhen } from "@/lib/run-steps";

const WINDOW_LABELS = { "5h": "Last 5 hours", "24h": "Last 24 hours", "7d": "Last 7 days" } as const;
const count = z.number().int().min(0);
const creditsSchema = z.object({
  windows: z.array(z.object({ name: z.enum(["5h", "24h", "7d"]), used: count, limit: count, remaining: count, oldestExpiresAt: z.string().nullable() })),
});

export interface CreditWindowView {
  name: keyof typeof WINDOW_LABELS;
  used: number;
  limit: number;
  remaining: number;
  /** When the oldest counted spend leaves this window, so credits come back; null when nothing is counted. */
  oldestExpiresAt: string | null;
}

export type CreditsState = { kind: "loading" } | { kind: "failed"; message: string } | { kind: "ready"; windows: CreditWindowView[] };

/** Reads GET /api/credits; null when the body is not the contract (it is then reported as a failure, never shown half-read). */
export function parseCredits(body: unknown): CreditWindowView[] | null {
  const parsed = creditsSchema.safeParse(body);
  return parsed.success ? parsed.data.windows : null;
}

const n = (value: number): string => value.toLocaleString("en-US");

/** The three credit windows (D-39): what is left in each and when more frees up. Presentational; `CreditsPanel` loads the data. */
export function CreditsView({ state }: { state: CreditsState }) {
  return (
    <section aria-labelledby="credits-heading" className="credits">
      <h1 id="credits-heading">Credits</h1>
      <p>
        Building courses and writing notes uses credits. Credits come back as your earlier work ages out of each window. Practising questions you already have uses none.
      </p>
      {state.kind === "loading" && (
        <p role="status" className="muted">
          Loading your credits…
        </p>
      )}
      {state.kind === "failed" && (
        <p role="alert" className="panel danger">
          {state.message}
        </p>
      )}
      {state.kind === "ready" && (
        <ul className="credits-list">
          {state.windows.map((w) => {
            const label = `${WINDOW_LABELS[w.name]}: ${n(w.remaining)} of ${n(w.limit)} credits left`;
            return (
              <li key={w.name} className="card credits-window">
                <h2>{WINDOW_LABELS[w.name]}</h2>
                <p className="credits-left">
                  <strong>
                    {n(w.remaining)} of {n(w.limit)}
                  </strong>{" "}
                  credits left
                </p>
                <div className="credits-meter" role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={w.limit} aria-valuenow={w.remaining}>
                  <span style={{ width: `${String(w.limit === 0 ? 0 : Math.round((w.remaining / w.limit) * 100))}%` }} />
                </div>
                <p className="help">{w.oldestExpiresAt === null || w.used === 0 ? "Nothing used in this window." : `More free up ${formatWhen(w.oldestExpiresAt)}.`}</p>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

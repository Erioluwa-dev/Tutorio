import type { ReactNode } from "react";

/** The student's accepted class topics for this course. Hidden while there are none, so most students never see it. */
export function ExtraTopicsView({ topics, study }: { topics: ReadonlyArray<{ conceptId: string; name: string }>; study: (topic: { conceptId: string; name: string }) => ReactNode }) {
  if (topics.length === 0) return null;
  return (
    <section aria-labelledby="extra-topics-heading">
      <h2 id="extra-topics-heading">
        Your extra topics<span className="module-count"> ({String(topics.length)})</span>
      </h2>
      <ul className="most-tested-list">
        {topics.map((t) => (
          <li key={t.conceptId} className="most-tested-row">
            <div className="most-tested-copy">
              <h3>{t.name}</h3>
            </div>
            {study(t)}
          </li>
        ))}
      </ul>
    </section>
  );
}

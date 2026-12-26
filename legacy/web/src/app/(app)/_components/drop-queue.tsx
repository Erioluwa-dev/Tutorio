import type { ReactNode } from "react";
import type { DropQueue, DropQueueReason } from "@tutorio/learning";
import "./drop-page.css";

const REASONS: Record<DropQueueReason, string> = {
  revise_first: "Revise first",
  covered: "Covered in class",
  extra: "Extra topic",
};

/**
 * "Learn this class": the order code chose (weak groundwork, then what the class covered, then the student's extra
 * topics), with one primary button for the next step. A session targets one concept, so the button studies only that.
 */
export function DropQueueSection({ queue, start }: { queue: DropQueue; start: (item: { conceptId: string; name: string; overlay: boolean }) => ReactNode }) {
  const doneCount = queue.items.filter((i) => i.done).length;
  return (
    <section aria-labelledby="learn-heading" className="drop-queue">
      <h2 id="learn-heading">Learn this class</h2>
      {queue.items.length === 0 ? (
        <p role="status" className="muted">
          Nothing to study from this class yet. Topics it covers, and extra topics you accept, will line up here.
        </p>
      ) : (
        <>
          <p className="muted" role="status">
            {queue.finished ? "You have worked through this class." : `${String(doneCount)} of ${String(queue.items.length)} done.`}
          </p>
          <ol className="drop-queue-list">
            {queue.items.map((item) => (
              <li key={item.conceptId} className={item.done ? "is-done" : item.conceptId === queue.next?.conceptId ? "is-next" : undefined}>
                <span className="drop-queue-mark" aria-hidden="true">{item.done ? "✓" : ""}</span>
                <span className="drop-queue-name">
                  {item.name}
                  {item.done && <span className="sr-only"> (done)</span>}
                </span>
                <span className="muted">{REASONS[item.reason]}</span>
              </li>
            ))}
          </ol>
          {queue.next !== null && start({ conceptId: queue.next.conceptId, name: queue.next.name, overlay: queue.next.kind === "overlay" })}
        </>
      )}
    </section>
  );
}

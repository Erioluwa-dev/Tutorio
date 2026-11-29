import Link from "next/link";
import type { KeyQueueItem } from "@tutorio/db";
import { KeyStatusBadge } from "@/app/(app)/_backend/key-status-badge";

export function reviewTitle(item: Pick<KeyQueueItem, "module" | "number" | "year">): string {
  if (item.module === null) return "Reported question";
  return [item.module.code, item.number === null ? null : `Question ${item.number}`, item.year].filter((part) => part !== null).join(" · ");
}

const dateFormat = new Intl.DateTimeFormat("en-NG", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" });

export function ReviewTime({ date }: { date: Date }) {
  return <time dateTime={date.toISOString()}>{dateFormat.format(date)} UTC</time>;
}

export function KeyQueueItems({ items, selectedId, page, hasNext, compact = false }: {
  items: KeyQueueItem[];
  selectedId?: string;
  page: number;
  hasNext: boolean;
  compact?: boolean;
}) {
  const pageParam = page > 1 ? `?page=${String(page)}` : "";
  return (
    <>
      <section aria-label="Answer key review queue" className={`key-review-list${compact ? " key-review-list-compact" : ""}`}>
        {items.length === 0 ? <p className="key-review-empty">No answer keys are waiting for review.</p> : (
          <ol>
            {items.map((item) => (
              <li key={item.questionId}>
                <Link
                  aria-current={selectedId === item.questionId ? "true" : undefined}
                  className="key-review-item"
                  href={`/admin/keys/${encodeURIComponent(item.questionId)}${pageParam}`}
                  prefetch={false}
                >
                  <span className="row-link-body">
                    <span className="key-review-item-topline">
                      <span className="key-review-item-title">{reviewTitle(item)}</span>
                      <KeyStatusBadge status={item.status} />
                    </span>
                    <span className="key-review-item-prompt">{item.preview}</span>
                    <span className="key-review-item-meta">
                      <span>{item.studentsAffected} {item.studentsAffected === 1 ? "student" : "students"} affected</span>
                      {item.lastEvidenceAt !== null && <span>Last evidence <ReviewTime date={item.lastEvidenceAt} /></span>}
                    </span>
                  </span>
                  {!compact && <span className="row-link-action" aria-hidden="true">Review →</span>}
                </Link>
              </li>
            ))}
          </ol>
        )}
      </section>
      {!compact && (page > 1 || hasNext) && (
        <nav aria-label="Key review pages" className="key-review-pages">
          {page > 1 && <Link className="btn btn-secondary" href={`/admin/keys?page=${String(page - 1)}`}>Previous page</Link>}
          {hasNext && <Link className="btn btn-secondary" href={`/admin/keys?page=${String(page + 1)}`}>Next</Link>}
        </nav>
      )}
    </>
  );
}

export function KeyQueue({ items, page, hasNext, admin }: { items: KeyQueueItem[]; page: number; hasNext: boolean; admin: boolean }) {
  return (
    <div className="wide-page key-review key-review-queue">
      <header className="key-review-header">
        <div>
          <h1>Answers to check</h1>
          <p className="key-review-intro">Proposed and disputed answers, sorted by how many students they affect.</p>
        </div>
        {admin && <nav aria-label="Admin review" className="key-review-nav">
          <Link className="btn btn-secondary" href="/admin">Admin queue</Link>
          <Link className="btn btn-secondary" href="/admin/teachers">Teachers</Link>
        </nav>}
      </header>
      <KeyQueueItems items={items} page={page} hasNext={hasNext} />
    </div>
  );
}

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

export function KeyQueue({ items, page, hasNext, admin }: { items: KeyQueueItem[]; page: number; hasNext: boolean; admin: boolean }) {
  return (
    <div className="panel">
      <h1>Answer key review</h1>
      {admin && <nav aria-label="Admin review"><Link className="btn btn-secondary btn-sm" href="/admin">Admin queue</Link>{" "}<Link className="btn btn-secondary btn-sm" href="/admin/teachers">Teachers</Link></nav>}
      {items.length === 0 ? <p>No answer keys are waiting for review.</p> : (
        <ol>
          {items.map((item) => (
            <li key={item.questionId}>
              <Link className="row-link" href={`/admin/keys/${encodeURIComponent(item.questionId)}`} prefetch={false}>
                <span className="row-link-body">
                  <span className="row-link-title">{reviewTitle(item)}</span>
                  <span className="row-link-meta" style={{ overflowWrap: "anywhere" }}>{item.preview}</span>
                  <span className="row-link-meta">
                    {item.studentsAffected} {item.studentsAffected === 1 ? "student" : "students"} affected
                    {item.lastEvidenceAt === null ? null : <> · Last evidence <ReviewTime date={item.lastEvidenceAt} /></>}
                  </span>
                </span>
                <KeyStatusBadge status={item.status} />
              </Link>
            </li>
          ))}
        </ol>
      )}
      {(page > 1 || hasNext) && (
        <nav aria-label="Key review pages">
          {page > 1 && <Link className="btn btn-secondary" href={`/admin/keys?page=${String(page - 1)}`}>Previous</Link>}{" "}
          {hasNext && <Link className="btn btn-secondary" href={`/admin/keys?page=${String(page + 1)}`}>Next</Link>}
        </nav>
      )}
    </div>
  );
}

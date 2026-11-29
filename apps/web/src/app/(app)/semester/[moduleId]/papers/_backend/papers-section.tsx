import { getPastPapers } from "@/lib/server";
import { KeyStatusBadge } from "../../../../_backend/key-status-badge";
import { AutoRefresh } from "./review";

const STATUS_TEXT = {
  awaiting_map: "Waiting for the course map",
  extracting: "Reading the paper",
  review: "Ready to check",
  confirmed: "Confirmed",
  failed: "Couldn't be read",
} as const;

const snippet = (s: string): string => (s.length > 120 ? `${s.slice(0, 117)}...` : s);

/** The student's past papers in the module and their confirmed questions with answer status. Loads its own data when rendered. */
export async function PapersSection({ moduleId, userId }: { moduleId: string; userId: string }) {
  const papers = await getPastPapers().listPapers(userId, moduleId);
  if (!papers.ok) return null;
  const items = await getPastPapers().listModuleItems(userId, moduleId);
  const rows = items.ok ? items.value : [];
  if (papers.value.length === 0 && rows.length === 0) return null;

  return (
    <div data-testid="past-papers">
      <h2 id="past-papers-heading">Past papers</h2>
      <AutoRefresh active={papers.value.some((p) => p.status === "extracting")} />
      {papers.value.length > 0 && <ul className="plain">
        {papers.value.map((p) => (
          <li key={p.id}>
            <a className="row-link" href={`/semester/${moduleId}/papers/${p.id}`}>
              <span>{p.label ?? p.fileName}</span>
              <span className="muted">
                {" "}
                · {STATUS_TEXT[p.status]}
                {p.itemCount > 0 && ` · ${String(p.itemCount)} questions`}
              </span>
            </a>
            {p.status === "confirmed" && (
              <p className="muted">
                {p.counts.verified} verified · {p.counts.proposed} proposed · {p.counts.unkeyed} no answer yet · {p.counts.disputed} disputed
              </p>
            )}
          </li>
        ))}
      </ul>}
      {rows.length > 0 && (
        <ul className="plain" data-testid="past-questions" aria-label="Past questions">
          {rows.map((i) => (
            <li key={i.practiceId}>
              <a className="row-link" href={`/semester/${moduleId}/papers/practice/${i.practiceId}`}>
                <span>
                  {i.paperLabel ?? "Past paper"} · Q{i.number}: {snippet(i.prompt)}
                </span>
              </a>
              <p>
                <KeyStatusBadge status={i.keyStatus} />
                {i.concepts.length > 0 && <span className="muted"> · {i.concepts.join(", ")}</span>}
              </p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

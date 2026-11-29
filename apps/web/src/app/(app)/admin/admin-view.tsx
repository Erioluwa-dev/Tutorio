import Link from "next/link";
import type { ReactNode } from "react";
import type { AdminOverview } from "@tutorio/db";
import { RichText } from "../_components/rich-text";
import { hrefFor, SECTIONS, type QueueData, type QueueItem, type SectionId, type Selection } from "./queue";
import { ContentReportButtons, QuestionDecisionButtons, RefreshFlagsButton, ReviewButtons } from "./review-buttons";

const CONTENT_KIND = { teaching: "Teaching text", feedback: "Feedback", tutor: "Tutor reply", notes: "Study notes" } as const;

const SECTION_HELP: Record<SectionId, string> = {
  reports: "Questions students reported, most reported first. Notes are written by students and shown as plain text.",
  content:
    "Reports about teaching text, feedback, tutor replies and study notes, oldest first. Excerpts and notes are written by students (a tutor reply is the reply the student saw) and shown as plain text.",
  flags: "Questions that strong students keep failing, or that nobody gets right, oldest first. A flag is a prompt to check the key, not a verdict.",
  checks: "Does each question's answer key follow from the fact card it cites? Oldest first.",
  retired: "Questions taken out of service. They are never served again; past attempts and mastery were not changed.",
};

const EMPTY: Record<SectionId, string> = {
  reports: "No open reports.",
  content: "No open reports.",
  flags: "No open flags.",
  checks: "Nothing is waiting for review.",
  retired: "No questions have been retired.",
};

/** One line for the list preview: code fences dropped, whitespace collapsed (the detail shows the full prompt). */
const preview = (text: string): string => text.replace(/```[\w-]*/g, " ").replace(/\s+/g, " ").trim();

const date = (d: Date): string => d.toISOString().slice(0, 10);
const plural = (n: number, word: string): string => `${String(n)} ${word}${n === 1 ? "" : "s"}`;

/** Title and meta line of an item in the queue list. */
function summary(item: QueueItem): { kicker: string; title: string; meta: string } {
  switch (item.kind) {
    case "reports":
      return { kicker: plural(item.data.reports, "report"), title: preview(item.data.prompt), meta: `First reported ${date(item.data.firstReportedAt)}` };
    case "content":
      return {
        kicker: `${CONTENT_KIND[item.data.kind]}${item.data.conceptName !== null ? `: ${item.data.conceptName}` : ""}`,
        title: item.data.excerpt ?? item.data.note ?? `Problem: ${item.data.reason}`,
        meta: `Reported ${date(item.data.createdAt)}`,
      };
    case "flags":
      return { kicker: item.data.reason.replaceAll("_", " "), title: preview(item.data.prompt), meta: `Flagged ${date(item.data.flaggedAt)}` };
    case "checks":
      return { kicker: `${item.data.factCard.subject} · ${item.data.factCard.syllabusCode}`, title: preview(item.data.question.prompt), meta: `Queued ${date(item.data.createdAt)}` };
    case "retired":
      return { kicker: "Retired", title: `Question ${item.data.questionId}`, meta: "Never served again" };
  }
}

function SectionNav({ current, counts }: { current: SectionId; counts: QueueData["counts"] }) {
  return (
    <nav aria-label="Review queue sections" className="admin-sections">
      <ul>
        {SECTIONS.map((s) => (
          <li key={s.id}>
            <Link href={hrefFor(s.id)} aria-current={s.id === current ? "true" : undefined}>
              <span>{s.label}</span>
              <span className="admin-count">
                {counts[s.id]}
                <span className="sr-only"> open</span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

function QueueList({ selection }: { selection: Selection }) {
  const label = SECTIONS.find((s) => s.id === selection.section)?.label ?? "";
  return (
    <section aria-labelledby="admin-list-heading" className="admin-list">
      <h2 id="admin-list-heading">{label}</h2>
      <p className="help">{SECTION_HELP[selection.section]}</p>
      {selection.items.length === 0 ? (
        <p className="admin-empty">{EMPTY[selection.section]}</p>
      ) : (
        <ol className="admin-items">
          {selection.items.map((item) => {
            const s = summary(item);
            const current = selection.selected?.id === item.id;
            return (
              <li key={item.id}>
                <Link className="row-link admin-item" href={`${hrefFor(selection.section, item.id)}#admin-detail`} aria-current={current ? "true" : undefined}>
                  <span className="row-link-body">
                    <span className="admin-item-kicker">{s.kicker}</span>
                    <span className="row-link-title admin-item-title">{s.title}</span>
                    <span className="row-link-meta">{s.meta}</span>
                  </span>
                </Link>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

function AnswerEvidenceSlot({ questionId }: { questionId: string }) {
  return (
    <section aria-labelledby="admin-evidence-heading" className="admin-evidence" data-slot="answer-evidence">
      <h3 id="admin-evidence-heading">Answer evidence</h3>
      <Link className="btn btn-secondary btn-sm" href={`/admin/keys/${encodeURIComponent(questionId)}`}>Open answer evidence</Link>
    </section>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="admin-field">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function Detail({ item }: { item: QueueItem }) {
  switch (item.kind) {
    case "reports": {
      const r = item.data;
      return (
        <>
          <div className="admin-detail-head">
            <p className="admin-item-kicker">Question reports · {plural(r.reports, "report")}</p>
            <h2 id="admin-detail-heading">Reported question</h2>
          </div>
          <div className="admin-prompt">
            <RichText text={r.prompt} />
          </div>
          <dl className="admin-fields">
            {r.expectedAnswer !== null && <Field label="Answer key">{r.expectedAnswer}</Field>}
            <Field label="Reasons">
              {Object.entries(r.reasons)
                .map(([reason, n]) => `${reason.replace("_", " ")} (${String(n)})`)
                .join(", ")}
            </Field>
            {r.notes.length > 0 && (
              <Field label="Students wrote">
                <ul>
                  {r.notes.map((note, i) => (
                    <li key={i}>{note}</li>
                  ))}
                </ul>
              </Field>
            )}
            <Field label="First reported">{date(r.firstReportedAt)}</Field>
          </dl>
          <AnswerEvidenceSlot questionId={r.questionId} />
          <div className="admin-decide">
            <QuestionDecisionButtons questionId={r.questionId} />
          </div>
        </>
      );
    }
    case "content": {
      const r = item.data;
      return (
        <>
          <div className="admin-detail-head">
            <p className="admin-item-kicker">Content reports · {CONTENT_KIND[r.kind]}</p>
            <h2 id="admin-detail-heading">{r.conceptName ?? CONTENT_KIND[r.kind]}</h2>
          </div>
          <dl className="admin-fields">
            <Field label="Problem">{r.reason}</Field>
            {r.excerpt !== null && <Field label={r.kind === "tutor" ? "Reply" : "Reported part"}>{r.excerpt}</Field>}
            {r.noteSummary !== null && <Field label="Note summary">{r.noteSummary}</Field>}
            {r.note !== null && <Field label="Student wrote">{r.note}</Field>}
            <Field label="Reported">
              {date(r.createdAt)}
              {r.sessionId !== null && <> · session {r.sessionId}</>}
            </Field>
          </dl>
          <div className="admin-decide">
            <ContentReportButtons reportId={r.id} />
          </div>
        </>
      );
    }
    case "flags": {
      const f = item.data;
      return (
        <>
          <div className="admin-detail-head">
            <p className="admin-item-kicker">Flagged questions · {f.reason.replaceAll("_", " ")}</p>
            <h2 id="admin-detail-heading">Flagged question</h2>
          </div>
          <div className="admin-prompt">
            <RichText text={f.prompt} />
          </div>
          <dl className="admin-fields">
            {f.expectedAnswer !== null && <Field label="Answer key">{f.expectedAnswer}</Field>}
            {f.detail !== "" && <Field label="Why it was flagged">{f.detail}</Field>}
            <Field label="Flagged">{date(f.flaggedAt)}</Field>
          </dl>
          <AnswerEvidenceSlot questionId={f.questionId} />
          <div className="admin-decide">
            <QuestionDecisionButtons questionId={f.questionId} flagReason={f.reason} />
          </div>
        </>
      );
    }
    case "checks": {
      const r = item.data;
      return (
        <>
          <div className="admin-detail-head">
            <p className="admin-item-kicker">
              Fact checks · {r.factCard.subject} · {r.factCard.syllabusCode}
            </p>
            <h2 id="admin-detail-heading">Question to check</h2>
          </div>
          <div className="admin-prompt">
            <RichText text={r.question.prompt} />
          </div>
          <dl className="admin-fields">
            {r.question.expectedAnswer !== null && <Field label="Answer key">{r.question.expectedAnswer}</Field>}
            <Field label="Fact card">{r.factCard.text}</Field>
            <Field label="Queued">{date(r.createdAt)}</Field>
          </dl>
          <AnswerEvidenceSlot questionId={r.question.id} />
          <div className="admin-decide">
            <ReviewButtons reviewId={r.id} />
          </div>
        </>
      );
    }
    case "retired":
      return (
        <>
          <div className="admin-detail-head">
            <p className="admin-item-kicker">Retired questions</p>
            <h2 id="admin-detail-heading">Question {item.data.questionId}</h2>
          </div>
          <p>This question is never served to students again. Its open reports and flags were closed when it was retired. There is nothing to decide here.</p>
        </>
      );
  }
}

function DetailPanel({ selection }: { selection: Selection }) {
  return (
    <section id="admin-detail" aria-labelledby="admin-detail-heading" className="admin-detail" tabIndex={-1}>
      {selection.missing && (
        <p role="status" className="notice">
          That item is no longer open. It may have just been decided.
        </p>
      )}
      {selection.selected === null ? (
        <h2 id="admin-detail-heading" className="admin-empty-detail">
          Nothing selected
        </h2>
      ) : (
        <Detail key={selection.selected.id} item={selection.selected} />
      )}
    </section>
  );
}

function Totals({ overview }: { overview: AdminOverview }) {
  const { agentRuns } = overview;
  return (
    <div className="admin-totals">
      <section aria-labelledby="totals-heading">
        <h2 id="totals-heading">Totals</h2>
        <ul className="stats">
          <li><strong>{overview.users}</strong> users</li>
          <li><strong>{overview.courses}</strong> courses</li>
          <li><strong>{overview.sessions}</strong> sessions</li>
          <li><strong>{overview.activeSessions}</strong> in progress</li>
        </ul>
      </section>
      <section aria-labelledby="ai-heading">
        <h2 id="ai-heading">AI calls, last 24 hours</h2>
        <ul className="stats">
          <li><strong>{agentRuns.calls}</strong> calls</li>
          <li><strong>{agentRuns.failed}</strong> failed</li>
          <li><strong>{agentRuns.tokens.toLocaleString("en")}</strong> tokens</li>
          <li><strong>${agentRuns.cost.toFixed(2)}</strong> estimated cost</li>
        </ul>
      </section>
    </div>
  );
}

/** The desktop review queue: sections, the section's items, and the selected item with its decision buttons. */
export function AdminView({ overview, data, selection }: { overview: AdminOverview; data: QueueData; selection: Selection }) {
  return (
    <div className="wide-page admin">
      <header className="admin-head">
        <div>
          <p className="eyebrow">Admin</p>
          <h1>Review queue</h1>
          <p className="muted">Internal only. No student answers or personal details are shown.</p>
        </div>
        <div className="admin-refresh">
          <Link className="btn btn-secondary btn-sm" href="/admin/keys">Answer key review</Link>{" "}
          <Link className="btn btn-secondary btn-sm" href="/admin/teachers">Teachers</Link>{" "}
          <RefreshFlagsButton />
        </div>
      </header>

      <div className="admin-queue">
        <SectionNav current={selection.section} counts={data.counts} />
        <QueueList selection={selection} />
        <DetailPanel selection={selection} />
      </div>

      <Totals overview={overview} />
    </div>
  );
}

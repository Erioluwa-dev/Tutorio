import Link from "next/link";
import type { KeyValue, MarkingScheme } from "@tutorio/core";
import { REVIEW_REDACTION, type KeyQueueItem, type KeyReviewItem } from "@tutorio/db";
import { KeyStatusBadge } from "@/app/(app)/_backend/key-status-badge";
import { DecisionForm } from "./decision-form";
import { KeyQueueItems, ReviewTime, reviewTitle } from "./queue";

function KeyContents({ value }: { value: KeyValue | null }) {
  if (value === null) return null;
  if (value.kind === "answer") return <p className="key-review-prewrap">{value.answer}</p>;
  return (
    <>
      <ul className="key-review-points">{value.scheme.points.map((point) => <li key={point.id}><span>{point.description}</span><strong>{point.marks} marks</strong></li>)}</ul>
      <p className="help">Points needed for partial credit · {value.scheme.partial_min}</p>
    </>
  );
}

const verifyPrefill = (value: string | null | undefined) => value?.includes(REVIEW_REDACTION) === true ? "" : (value ?? "");

function VerifyFields({ item, marking }: { item: KeyReviewItem; marking: MarkingScheme | null }) {
  if (item.keyClass === "open") {
    return (
      <fieldset className="key-review-marking-fields">
        <legend>Marking points</legend>
        <input name="answerKind" type="hidden" value="marking" />
        {item.marks !== null && <p className="help">Points must total {item.marks} marks.</p>}
        {Array.from({ length: 6 }, (_, i) => {
          const point = marking?.points[i];
          return (
            <div className="field" key={i}>
              <label htmlFor={`mark-description-${String(i)}`}>Point {i + 1}</label>
              <input id={`mark-description-${String(i)}`} name="description" maxLength={300} defaultValue={verifyPrefill(point?.description ?? item.rubric?.must_include[i]?.description)} />
              <label htmlFor={`mark-value-${String(i)}`}>Marks for point {i + 1}</label>
              <input id={`mark-value-${String(i)}`} name="marks" type="number" min="0" step="any" defaultValue={point?.marks} />
            </div>
          );
        })}
        <div className="field">
          <label htmlFor="partial-min">Points needed for partial credit</label>
          <input id="partial-min" name="partialMin" type="number" min="1" max="6" step="any" defaultValue={Math.max(1, marking?.partial_min ?? item.rubric?.partial_min ?? 1)} required />
        </div>
      </fieldset>
    );
  }
  const selectedOption = item.options?.find((option) => option.id === item.expectedAnswer);
  const answer = verifyPrefill(item.expectedAnswer);
  return (
    <div className="field">
      <input name="answerKind" type="hidden" value="answer" />
      <label htmlFor="verified-answer">{item.answerType === "multiple_choice" ? "Correct option" : "Correct answer"}</label>
      {item.answerType === "multiple_choice" ? (
        <select id="verified-answer" name="answer" defaultValue={selectedOption?.text.includes(REVIEW_REDACTION) === true ? "" : answer} required>
          <option value="" disabled>Choose an option</option>
          {item.options?.map((option, i) => <option value={option.id ?? ""} disabled={option.id === null} key={i}>{option.id === null ? "" : option.id + ". "}{option.text}</option>)}
        </select>
      ) : (
        <textarea id="verified-answer" name="answer" maxLength={2000} defaultValue={answer} required />
      )}
    </div>
  );
}

function DecisionPanel({ item, marking, admin }: { item: KeyReviewItem; marking: MarkingScheme | null; admin: boolean }) {
  const { questionId } = item;
  return (
    <>
      <p className="key-review-remarking">A decision is saved as key evidence. When a key changes, Tutorio rechecks past attempts and notifies affected students.</p>
      <div className="key-review-decision-grid">
        <section className="key-review-form" aria-label="Verify answer">
          <DecisionForm questionId={questionId} requestId={crypto.randomUUID()} kind="verify" label="Verify" buttonClass="btn-primary">
            <VerifyFields item={item} marking={marking} />
            <div className="field">
              <label htmlFor="verify-note">Verification note (optional)</label>
              <textarea id="verify-note" name="note" maxLength={1000} />
            </div>
            {item.canPin || item.pinnedShared ? (
              <p>
                <label><input type="checkbox" name="holdsMarkScheme" defaultChecked={item.pinnedShared} /> I hold the mark scheme</label>
                <span className="row-link-meta">Pin this question so it stays available if students stop sharing it.</span>
              </p>
            ) : <p className="help">Pinning is available for past-paper questions already shared by a student.</p>}
          </DecisionForm>
        </section>
        <section className="key-review-form" aria-label="Keep answer disputed">
          <DecisionForm questionId={questionId} requestId={crypto.randomUUID()} kind="dispute" label="Keep disputed" buttonClass="btn-secondary">
            <div className="field">
              <label htmlFor="dispute-note">Reason for keeping this answer disputed</label>
              <textarea id="dispute-note" name="note" maxLength={1000} required />
            </div>
          </DecisionForm>
        </section>
      </div>
      {admin && (
        <div className="key-review-admin-actions" aria-label="Administrator actions">
          <DecisionForm
            questionId={questionId} requestId={crypto.randomUUID()} kind="clear" label="Clear human decisions" buttonClass="btn-quiet"
            expectedLastDecisionAt={item.lastHumanDecisionAt?.toISOString() ?? null}
          />
          <DecisionForm questionId={questionId} requestId={crypto.randomUUID()} kind="retire" label="Retire" buttonClass="btn-danger" />
        </div>
      )}
    </>
  );
}

export function KeyReviewDetail({ item, queueItems, page, hasNext, admin }: {
  item: KeyReviewItem;
  queueItems: KeyQueueItem[];
  page: number;
  hasNext: boolean;
  admin: boolean;
}) {
  const marking = item.currentMarking;
  const current: KeyValue | null = marking !== null ? { kind: "marking", scheme: marking }
    : item.expectedAnswer !== null ? { kind: "answer", answer: item.expectedAnswer } : null;
  const backHref = page > 1 ? `/admin/keys?page=${String(page)}` : "/admin/keys";
  return (
    <div className="wide-page key-review key-review-detail-layout">
      <aside className="key-review-side" aria-label="Answer key review queue">
        <div className="key-review-side-head">
          <h2>Answers to check</h2>
          <p>Sorted by students affected.</p>
        </div>
        <KeyQueueItems items={queueItems} selectedId={item.questionId} page={page} hasNext={hasNext} compact />
      </aside>
      <article className="key-review-detail-content">
      <Link className="btn btn-secondary key-review-back" href={backHref}>Back to answer key review</Link>
      <header className="key-review-detail-head">
        <div>
          <p className="eyebrow">{item.module === null ? "Reported question" : `${item.module.institution} · ${item.module.code}${item.number === null ? "" : ` · Question ${item.number}`}${item.year === null ? "" : ` · ${String(item.year)}`}`}</p>
          <h1>{reviewTitle(item)}</h1>
        </div>
        <KeyStatusBadge status={item.status} />
      </header>
      <section className="key-review-card key-review-question" aria-label="Question">
        <h2>Question</h2>
        {item.stem !== null && <p className="key-review-prewrap">{item.stem}</p>}
        <p className="key-review-prompt">{item.prompt}</p>
        {item.options !== null && <ol className="key-review-options">{item.options.map((option, i) => <li key={i}>{option.id === null ? "" : option.id + ". "}{option.text}</li>)}</ol>}
      </section>
      <section className="key-review-card" aria-labelledby="current-key">
        <h2 id="current-key">Current key</h2>
        {current !== null ? <KeyContents value={current} /> : item.rubric !== null ? (
          <ul>{item.rubric.must_include.map((point) => <li key={point.id}>{point.description}</li>)}</ul>
        ) : <p>No answer is stored.</p>}
        {item.rule !== null && <p className="help">Resolution rule <code>{item.rule}</code></p>}
      </section>
      <section className="key-review-evidence" aria-labelledby="evidence-heading">
      <div className="key-review-section-heading">
        <div><p className="eyebrow">How the current key was reached</p><h2 id="evidence-heading">Answer evidence</h2></div>
        <span>{item.evidence.length} {item.evidence.length === 1 ? "record" : "records"}</span>
      </div>
      {item.evidence.length === 0 ? <p>No evidence has been recorded.</p> : (
        <div className="key-review-evidence-grid">
          {item.evidence.map((row, i) => (
            <article className={`key-review-card key-review-evidence-card${row.withdrawnAt === null ? "" : " is-withdrawn"}`} key={i}>
              <header><h3>{row.label}</h3><span className="key-review-verdict">{row.verdict}</span></header>
              <p className="help"><ReviewTime date={row.createdAt} /></p>
              <KeyContents value={row.value} />
              {row.note !== null && <p className="key-review-prewrap">{row.note}</p>}
              {row.withdrawnAt !== null && <p className="help">Withdrawn <ReviewTime date={row.withdrawnAt} /></p>}
            </article>
          ))}
        </div>
      )}
      </section>
      <section className="key-review-card" aria-labelledby="open-reports">
        <h2 id="open-reports">Open reports</h2>
        {item.reports.length === 0 ? <p>No open reports.</p> : (
          <ul>{item.reports.map((report, i) => (
            <li key={i}>
              {report.reason.replaceAll("_", " ")} · <ReviewTime date={report.createdAt} />
              {report.note !== null && <p className="key-review-prewrap">{report.note}</p>}
            </li>
          ))}</ul>
        )}
      </section>
      <section className="key-review-decisions" aria-labelledby="decision-heading">
        <div className="key-review-section-heading"><div><p className="eyebrow">Reviewer action</p><h2 id="decision-heading">Review decision</h2></div></div>
        <DecisionPanel item={item} marking={marking} admin={admin} />
      </section>
      </article>
    </div>
  );
}

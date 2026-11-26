import Link from "next/link";
import type { KeyValue, MarkingScheme } from "@tutorio/core";
import type { KeyReviewItem } from "@tutorio/db";
import { KeyStatusBadge } from "../../../_backend/key-status-badge";
import { DecisionForm } from "./decision-form";
import { ReviewTime, reviewTitle } from "./queue";

const grid = { display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(min(100%,20rem),1fr))", gap: "var(--s-4)" };
const plainText = { whiteSpace: "pre-wrap", overflowWrap: "anywhere" } as const;

function KeyContents({ value }: { value: KeyValue | null }) {
  if (value === null) return null;
  if (value.kind === "answer") return <p style={plainText}>{value.answer}</p>;
  return (
    <>
      <ul>{value.scheme.points.map((point) => <li key={point.id}>{point.description} ({point.marks} marks)</li>)}</ul>
      <p className="help">Points needed for partial credit · {value.scheme.partial_min}</p>
    </>
  );
}

function currentMarking(item: KeyReviewItem): MarkingScheme | null {
  if (item.rubric === null) return null;
  const criteria = item.rubric.must_include;
  const evidence = item.evidence.findLast(({ value, withdrawnAt }) => withdrawnAt === null &&
    value?.kind === "marking" && value.scheme.partial_min === item.rubric?.partial_min &&
    value.scheme.points.length === criteria.length && value.scheme.points.every((point, i) => point.description === criteria[i]?.description));
  return evidence?.value?.kind === "marking" ? evidence.value.scheme : null;
}

function VerifyFields({ item, marking }: { item: KeyReviewItem; marking: MarkingScheme | null }) {
  if (item.keyClass === "open") {
    return (
      <fieldset style={{ minWidth: 0 }}>
        <legend>Marking points</legend>
        <input name="answerKind" type="hidden" value="marking" />
        {item.marks !== null && <p className="help">Points must total {item.marks} marks.</p>}
        {Array.from({ length: 6 }, (_, i) => {
          const point = marking?.points[i];
          return (
            <div className="field" key={i}>
              <label htmlFor={`mark-description-${String(i)}`}>Point {i + 1}</label>
              <input id={`mark-description-${String(i)}`} name="description" maxLength={300} defaultValue={point?.description ?? item.rubric?.must_include[i]?.description} />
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
  return (
    <div className="field">
      <input name="answerKind" type="hidden" value="answer" />
      <label htmlFor="verified-answer">{item.answerType === "multiple_choice" ? "Correct option" : "Correct answer"}</label>
      {item.answerType === "multiple_choice" ? (
        <select id="verified-answer" name="answer" defaultValue={item.expectedAnswer ?? ""} required>
          <option value="" disabled>Choose an option</option>
          {item.options?.map((option) => <option value={option.id} key={option.id}>{option.id}. {option.text}</option>)}
        </select>
      ) : (
        <textarea id="verified-answer" name="answer" maxLength={2000} defaultValue={item.expectedAnswer ?? ""} required />
      )}
    </div>
  );
}

function DecisionPanel({ item, marking, admin }: { item: KeyReviewItem; marking: MarkingScheme | null; admin: boolean }) {
  const { questionId } = item;
  return (
    <>
      <h2>Review decision</h2>
      <p>Affected students&apos; attempts will be re-marked when automatic re-marking becomes available.</p>
      <div style={grid}>
        <section className="panel" aria-label="Verify answer">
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
        <section className="panel" aria-label="Keep answer disputed">
          <DecisionForm questionId={questionId} requestId={crypto.randomUUID()} kind="dispute" label="Keep disputed" buttonClass="btn-secondary">
            <div className="field">
              <label htmlFor="dispute-note">Reason for keeping this answer disputed</label>
              <textarea id="dispute-note" name="note" maxLength={1000} required />
            </div>
          </DecisionForm>
        </section>
      </div>
      {admin && (
        <div style={grid}>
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

export function KeyReviewDetail({ item, admin }: { item: KeyReviewItem; admin: boolean }) {
  const marking = currentMarking(item);
  const current: KeyValue | null = marking !== null ? { kind: "marking", scheme: marking }
    : item.expectedAnswer !== null ? { kind: "answer", answer: item.expectedAnswer } : null;
  return (
    <div className="wide-page">
      <p><Link className="btn btn-secondary btn-sm" href="/admin/keys">Back to answer key review</Link></p>
      <h1>{reviewTitle(item)}</h1>
      <KeyStatusBadge status={item.status} />
      <section className="panel" aria-label="Question">
        {item.stem !== null && <p style={plainText}>{item.stem}</p>}
        <p style={plainText}>{item.prompt}</p>
        {item.options !== null && <ul>{item.options.map((option) => <li key={option.id}>{option.id}. {option.text}</li>)}</ul>}
      </section>
      <section className="panel" aria-labelledby="current-key">
        <h2 id="current-key">Current key</h2>
        {current !== null ? <KeyContents value={current} /> : item.rubric !== null ? (
          <ul>{item.rubric.must_include.map((point) => <li key={point.id}>{point.description}</li>)}</ul>
        ) : <p>No answer is stored.</p>}
        {item.rule !== null && <p className="help">Resolution rule <code>{item.rule}</code></p>}
      </section>
      <h2>Answer evidence</h2>
      {item.evidence.length === 0 ? <p>No evidence has been recorded.</p> : (
        <div style={grid}>
          {item.evidence.map((row, i) => (
            <article className="panel" key={i} style={row.withdrawnAt === null ? undefined : { textDecoration: "line-through" }}>
              <h3>{row.label}</h3>
              <p className="help">{row.verdict} · <ReviewTime date={row.createdAt} /></p>
              <KeyContents value={row.value} />
              {row.note !== null && <p style={plainText}>{row.note}</p>}
              {row.withdrawnAt !== null && <p className="help">Withdrawn <ReviewTime date={row.withdrawnAt} /></p>}
            </article>
          ))}
        </div>
      )}
      <section className="panel" aria-labelledby="open-reports">
        <h2 id="open-reports">Open reports</h2>
        {item.reports.length === 0 ? <p>No open reports.</p> : (
          <ul>{item.reports.map((report, i) => (
            <li key={i}>
              {report.reason.replaceAll("_", " ")} · <ReviewTime date={report.createdAt} />
              {report.note !== null && <p style={plainText}>{report.note}</p>}
            </li>
          ))}</ul>
        )}
      </section>
      <DecisionPanel item={item} marking={marking} admin={admin} />
    </div>
  );
}

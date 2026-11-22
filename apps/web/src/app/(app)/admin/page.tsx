import Link from "next/link";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { adminOverview, listFlaggedQuestions, listOpenContentReports, listPendingReviewItems, listReportedQuestions } from "@tutorio/db";
import { isAdmin } from "@/lib/admin";
import { getAuth, getDb } from "@/lib/server";
import { ContentReportButtons, QuestionDecisionButtons, RefreshFlagsButton, ReviewButtons } from "./review-buttons";

export const dynamic = "force-dynamic";

const DAY_MS = 24 * 60 * 60 * 1000;

const CONTENT_KIND = { teaching: "Teaching text", feedback: "Feedback", tutor: "Tutor reply", notes: "Study notes" } as const;

export default async function AdminPage() {
  const session = await getAuth().api.getSession({ headers: await headers() });
  if (!session) redirect("/sign-in");
  // Not-found rather than "forbidden", so the page does not advertise itself to students.
  if (!isAdmin(session.user.email, process.env)) notFound();
  const db = getDb();
  const [overview, reviews, reported, flagged, contentReports] = await Promise.all([
    adminOverview(db, new Date(Date.now() - DAY_MS)),
    listPendingReviewItems(db),
    listReportedQuestions(db),
    listFlaggedQuestions(db),
    listOpenContentReports(db),
  ]);
  const { agentRuns } = overview;

  return (
    <>
      <p>
        <Link href="/dashboard">Dashboard</Link>
      </p>
      <h1>Admin</h1>
      <p className="muted">Internal only. Counts and the review queue; no student answers or personal details are shown.</p>

      <section aria-labelledby="totals-heading">
        <h2 id="totals-heading">Totals</h2>
        <ul className="stats">
          <li><strong>{overview.users}</strong> users</li>
          <li><strong>{overview.courses}</strong> courses</li>
          <li><strong>{overview.sessions}</strong> sessions</li>
          <li><strong>{overview.activeSessions}</strong> in progress</li>
          <li><strong>{overview.pendingReviews}</strong> reviews pending</li>
          <li><strong>{overview.reportedQuestions}</strong> questions reported</li>
          <li><strong>{overview.flaggedQuestions}</strong> questions flagged</li>
          <li><strong>{overview.contentReports}</strong> text reports</li>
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

      <section aria-labelledby="reported-heading">
        <h2 id="reported-heading">Reported by students</h2>
        <p className="help">Most reported first. Notes are written by students and shown as plain text.</p>
        {reported.length === 0 ? (
          <p>No open reports.</p>
        ) : (
          <ol className="plain">
            {reported.map((r) => (
              <li key={r.questionId}>
                <article className="card">
                  <h3>
                    {r.reports} {r.reports === 1 ? "report" : "reports"}
                  </h3>
                  <p>
                    <strong>Question:</strong> {r.prompt}
                  </p>
                  {r.expectedAnswer !== null && (
                    <p>
                      <strong>Answer key:</strong> {r.expectedAnswer}
                    </p>
                  )}
                  <p className="muted">
                    Reasons:{" "}
                    {Object.entries(r.reasons)
                      .map(([reason, n]) => `${reason.replace("_", " ")} (${String(n)})`)
                      .join(", ")}
                  </p>
                  {r.notes.length > 0 && (
                    <ul>
                      {r.notes.map((note, i) => (
                        <li key={i}>{note}</li>
                      ))}
                    </ul>
                  )}
                  <p className="muted">First reported {r.firstReportedAt.toISOString().slice(0, 10)}</p>
                  <QuestionDecisionButtons questionId={r.questionId} />
                </article>
              </li>
            ))}
          </ol>
        )}
      </section>

      <section aria-labelledby="content-heading">
        <h2 id="content-heading">Mistakes reported in text</h2>
        <p className="help">
          Reports about teaching text, feedback, tutor replies and study notes. Oldest first. Excerpts and notes are written by students (a tutor
          reply is the reply the student saw) and shown as plain text.
        </p>
        {contentReports.length === 0 ? (
          <p>No open reports.</p>
        ) : (
          <ol className="plain">
            {contentReports.map((r) => (
              <li key={r.id}>
                <article className="card">
                  <h3>
                    {CONTENT_KIND[r.kind]}
                    {r.conceptName !== null && <>: {r.conceptName}</>}
                  </h3>
                  <p className="muted">Problem: {r.reason}</p>
                  {r.excerpt !== null && (
                    <p>
                      <strong>{r.kind === "tutor" ? "Reply:" : "Reported part:"}</strong> {r.excerpt}
                    </p>
                  )}
                  {r.noteSummary !== null && (
                    <p>
                      <strong>Note summary:</strong> {r.noteSummary}
                    </p>
                  )}
                  {r.note !== null && (
                    <p>
                      <strong>Student wrote:</strong> {r.note}
                    </p>
                  )}
                  <p className="muted">
                    Reported {r.createdAt.toISOString().slice(0, 10)}
                    {r.sessionId !== null && <> · session {r.sessionId}</>}
                  </p>
                  <ContentReportButtons reportId={r.id} />
                </article>
              </li>
            ))}
          </ol>
        )}
      </section>

      <section aria-labelledby="flagged-heading">
        <h2 id="flagged-heading">Flagged by student behaviour</h2>
        <p className="help">
          Questions that strong students keep failing, or that nobody gets right. A flag is a prompt to check the key, not a verdict.
        </p>
        <RefreshFlagsButton />
        {flagged.length === 0 ? (
          <p>No open flags.</p>
        ) : (
          <ol className="plain">
            {flagged.map((f) => (
              <li key={`${f.questionId}:${f.reason}`}>
                <article className="card">
                  <h3>{f.reason.replaceAll("_", " ")}</h3>
                  <p>{f.detail}</p>
                  <p>
                    <strong>Question:</strong> {f.prompt}
                  </p>
                  {f.expectedAnswer !== null && (
                    <p>
                      <strong>Answer key:</strong> {f.expectedAnswer}
                    </p>
                  )}
                  <QuestionDecisionButtons questionId={f.questionId} flagReason={f.reason} />
                </article>
              </li>
            ))}
          </ol>
        )}
      </section>

      <section aria-labelledby="queue-heading">
        <h2 id="queue-heading">Review queue</h2>
        <p className="help">Does each question&apos;s answer key follow from the fact card it cites? Oldest first.</p>
        {reviews.length === 0 ? (
          <p>Nothing is waiting for review.</p>
        ) : (
          <ol className="plain">
            {reviews.map((r) => (
              <li key={r.id}>
                <article>
                  <h3>
                    {r.factCard.subject} · {r.factCard.syllabusCode}
                  </h3>
                  <p>
                    <strong>Fact:</strong> {r.factCard.text}
                  </p>
                  <p>
                    <strong>Question:</strong> {r.question.prompt}
                  </p>
                  {r.question.expectedAnswer !== null && (
                    <p>
                      <strong>Answer key:</strong> {r.question.expectedAnswer}
                    </p>
                  )}
                  <p className="muted">Queued {r.createdAt.toISOString().slice(0, 10)}</p>
                  <ReviewButtons reviewId={r.id} />
                </article>
              </li>
            ))}
          </ol>
        )}
      </section>
    </>
  );
}

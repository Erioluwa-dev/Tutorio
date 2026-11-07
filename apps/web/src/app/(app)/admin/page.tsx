import Link from "next/link";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { adminOverview, listPendingReviewItems } from "@tutorio/db";
import { isAdmin } from "@/lib/admin";
import { getAuth, getDb } from "@/lib/server";
import { ReviewButtons } from "./review-buttons";

export const dynamic = "force-dynamic";

const DAY_MS = 24 * 60 * 60 * 1000;

export default async function AdminPage() {
  const session = await getAuth().api.getSession({ headers: await headers() });
  if (!session) redirect("/sign-in");
  // Not-found rather than "forbidden", so the page does not advertise itself to students.
  if (!isAdmin(session.user.email, process.env)) notFound();
  const db = getDb();
  const [overview, reviews] = await Promise.all([adminOverview(db, new Date(Date.now() - DAY_MS)), listPendingReviewItems(db)]);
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

import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { adminOverview, listFlaggedQuestions, listOpenContentReports, listPendingReviewItems, listReportedQuestions, listRetiredQuestionIds } from "@tutorio/db";
import { getAuth, getDb } from "@/lib/server";
import { AdminView } from "./admin-view";
import { adminAccess, select, type QueueData } from "./queue";
import "./admin.css";

export const dynamic = "force-dynamic";

const DAY_MS = 24 * 60 * 60 * 1000;

export default async function AdminPage({ searchParams }: { searchParams: Promise<{ section?: string | string[]; item?: string | string[] }> }) {
  const session = await getAuth().api.getSession({ headers: await headers() });
  const access = adminAccess(session, process.env);
  if (access === "sign-in") redirect("/sign-in");
  // Not-found rather than "forbidden", so the page does not advertise itself to students.
  if (access === "not-found") notFound();
  const db = getDb();
  const [overview, reviews, reported, flagged, contentReports, retiredIds] = await Promise.all([
    adminOverview(db, new Date(Date.now() - DAY_MS)),
    listPendingReviewItems(db),
    listReportedQuestions(db),
    listFlaggedQuestions(db),
    listOpenContentReports(db),
    listRetiredQuestionIds(db),
  ]);
  const data: QueueData = {
    counts: {
      reports: overview.reportedQuestions,
      content: overview.contentReports,
      flags: overview.flaggedQuestions,
      checks: overview.pendingReviews,
      retired: retiredIds.length,
    },
    reported,
    contentReports,
    flagged,
    reviews,
    retiredIds,
  };
  return <AdminView overview={overview} data={data} selection={select(await searchParams, data)} />;
}

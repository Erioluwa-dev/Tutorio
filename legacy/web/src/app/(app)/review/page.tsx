import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getAuth, getLearning } from "@/lib/server";
import { ReviewView } from "./review-view";

export const dynamic = "force-dynamic";

/** Review hub (screen 9): what is due, what is open, and when the next check comes. */
export default async function ReviewPage() {
  const session = await getAuth().api.getSession({ headers: await headers() });
  if (!session) redirect("/sign-in");
  const learning = getLearning();
  const dashboard = await learning.getDashboard(session.user.id);
  const details = (await Promise.all(dashboard.courses.map((c) => learning.getCourseDetail(session.user.id, c.courseId)))).flatMap((d) => (d === null ? [] : [d]));
  const open = dashboard.resumableSessions.filter((s) => s.mode === "review");
  const upcoming = details
    .flatMap((d) => d.concepts.filter((c) => c.nextReviewAt !== null && c.status !== "due_review").map((c) => ({ course: d.title, name: c.name, state: c.state, at: c.nextReviewAt ?? "" })))
    .sort((a, b) => a.at.localeCompare(b.at));

  return <ReviewView open={open} dueReviews={dashboard.dueReviews} upcoming={upcoming} />;
}

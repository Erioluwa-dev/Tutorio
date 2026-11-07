import Link from "next/link";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { friendlyMessage } from "@/lib/learning-actions";
import { getAuth, getLearning } from "@/lib/server";
import type { SessionView } from "@tutorio/learning";
import { SessionViewSwitch } from "./views";
import { TutorChat } from "./views/tutor-chat";

// Steps with a concept on screen and nothing being graded; the service enforces the same rule.
const TUTOR_VIEWS = new Set<SessionView["kind"]>(["teaching", "practice_question", "feedback", "reteach", "prerequisite_check"]);

const tutorKey = (view: SessionView): string =>
  [view.kind, view.conceptName, "question" in view ? view.question.id : ""].join(":");

export const dynamic = "force-dynamic";

export default async function LearnPage({ params }: { params: Promise<{ sessionId: string }> }) {
  const { sessionId } = await params;
  const session = await getAuth().api.getSession({ headers: await headers() });
  if (!session) redirect("/sign-in");
  const result = await getLearning().getView(session.user.id, sessionId);
  if (!result.ok) {
    if (result.error.code === "not_found") notFound();
    return (
      <>
        <h1>We could not load this session</h1>
        <p role="alert" className="error">
          {friendlyMessage(result.error.code)}
        </p>
        <Link href="/dashboard">Back to your dashboard</Link>
      </>
    );
  }
  const view = result.value;
  return (
    <>
      <SessionViewSwitch view={view} />
      {/* Keyed by step, so a new screen starts a new conversation about what is on it. */}
      {TUTOR_VIEWS.has(view.kind) && <TutorChat key={tutorKey(view)} sessionId={sessionId} conceptName={view.conceptName} />}
    </>
  );
}

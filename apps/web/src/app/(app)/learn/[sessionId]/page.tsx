import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { friendlyMessage } from "@/lib/learning-actions";
import { getAuth, getLearning } from "@/lib/server";
import { SessionViewSwitch } from "./views";
import { SessionFailed } from "./views/session-failed";

export const dynamic = "force-dynamic";

export default async function LearnPage({ params }: { params: Promise<{ sessionId: string }> }) {
  const { sessionId } = await params;
  const session = await getAuth().api.getSession({ headers: await headers() });
  if (!session) redirect("/sign-in");
  const result = await getLearning().getView(session.user.id, sessionId);
  if (!result.ok) {
    if (result.error.code === "not_found") notFound();
    return <SessionFailed message={friendlyMessage(result.error.code)} />;
  }
  return <SessionViewSwitch view={result.value} />;
}

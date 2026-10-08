import Link from "next/link";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { friendlyMessage } from "@/lib/learning-actions";
import { getAuth, getLearning } from "@/lib/server";
import { SessionViewSwitch } from "./views";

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
  return <SessionViewSwitch view={result.value} />;
}

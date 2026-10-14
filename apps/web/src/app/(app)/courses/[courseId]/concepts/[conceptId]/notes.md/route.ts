import { headers } from "next/headers";
import { getAuth, getLearning } from "@/lib/server";

export const dynamic = "force-dynamic";

export async function GET(_request: Request, { params }: { params: Promise<{ courseId: string; conceptId: string }> }) {
  const { courseId, conceptId } = await params;
  const session = await getAuth().api.getSession({ headers: await headers() });
  if (!session) return new Response("Sign in to export notes.", { status: 401 });
  const result = await getLearning().exportStudyNote(session.user.id, courseId, conceptId);
  if (!result.ok) {
    const status = result.error.code === "notes_locked" ? 403 : result.error.code === "notes_limit" ? 429 : 404;
    return new Response("Study notes are not available right now.", { status });
  }
  return new Response(result.value.markdown, {
    headers: {
      "content-type": "text/markdown; charset=utf-8",
      "content-disposition": `attachment; filename="${conceptId}-notes.md"`,
    },
  });
}

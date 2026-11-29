import { headers } from "next/headers";
import { getAuth, getModuleSheets } from "@/lib/server";
import { parseOutlineTopic } from "../outline-topic";

export async function GET(request: Request, { params }: { params: Promise<{ moduleId: string }> }): Promise<Response> {
  const session = await getAuth().api.getSession({ headers: await headers() });
  if (session === null) return new Response("Sign in to export study sheets.", { status: 401 });
  const values = new URL(request.url).searchParams.getAll("topic");
  const topic = parseOutlineTopic(values.length < 2 ? values[0] : values);
  if (topic === undefined) return new Response("Study sheet not found.", { status: 404 });
  const { moduleId } = await params;
  const result = await getModuleSheets().exportSheet(session.user.id, moduleId, topic);
  if (!result.ok) return new Response("Study sheet not found.", { status: 404 });
  const name = topic === null ? "summary-sheet.md" : "revision-sheet-" + String(topic) + ".md";
  return new Response(result.value.markdown, {
    headers: {
      "Content-Type": "text/markdown; charset=utf-8",
      "Content-Disposition": 'attachment; filename="' + name + '"',
      "Cache-Control": "private, no-store",
    },
  });
}

import { headers } from "next/headers";
import { isSameOrigin, teachStreamFlow } from "@/lib/teach-stream";
import { getAuth, getLearning } from "@/lib/server";

export const dynamic = "force-dynamic";

/** Streams the prose of the pending teaching or re-teaching explanation of one learning session. */
export async function POST(request: Request, { params }: { params: Promise<{ sessionId: string }> }): Promise<Response> {
  if (!isSameOrigin(request)) return Response.json({ error: "Forbidden" }, { status: 403 });
  const { sessionId } = await params;
  return teachStreamFlow(
    { learning: getLearning(), getSession: async () => getAuth().api.getSession({ headers: await headers() }) },
    sessionId,
    request.signal,
  );
}

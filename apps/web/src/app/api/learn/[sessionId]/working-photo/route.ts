import { headers } from "next/headers";
import { isSameOrigin } from "@/lib/teach-stream";
import { getAuth, getWorkingPhotos } from "@/lib/server";
import { workingPhotoFlow } from "@/lib/working-photo";

export const dynamic = "force-dynamic";

/** Transcribes a photo of handwritten working into text for the student to check (T-004). The photo is never stored. */
export async function POST(request: Request, { params }: { params: Promise<{ sessionId: string }> }): Promise<Response> {
  if (!isSameOrigin(request)) return Response.json({ error: "Forbidden" }, { status: 403 });
  const { sessionId } = await params;
  return workingPhotoFlow(
    { photos: getWorkingPhotos(), getSession: async () => getAuth().api.getSession({ headers: await headers() }) },
    sessionId,
    request,
  );
}

import { headers } from "next/headers";
import { getAuth, getMaterials } from "@/lib/server";

/** Owner-checked download of an original upload. There is no public or shareable URL for these files. */
export async function GET(_request: Request, { params }: { params: Promise<{ courseId: string; uploadId: string }> }): Promise<Response> {
  const { uploadId } = await params;
  const session = await getAuth().api.getSession({ headers: await headers() });
  if (session === null) return new Response("Unauthorized", { status: 401 });
  const result = await getMaterials().readMaterialFile(session.user.id, uploadId);
  if (!result.ok) return new Response("Not found", { status: result.error.code === "storage_unavailable" ? 503 : 404 });
  const ascii = result.value.fileName.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return new Response(Buffer.from(result.value.bytes), {
    headers: {
      "Content-Type": result.value.mimeType,
      "Content-Disposition": `attachment; filename="${ascii}"`,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-store",
    },
  });
}

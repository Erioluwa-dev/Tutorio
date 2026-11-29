import { headers } from "next/headers";
import { getAuth, getMaterials } from "./server";

/** Owner-checked download of an original upload. There is no public or shareable URL for these files. */
export async function materialFileResponse(uploadId: string, showPdf = false): Promise<Response> {
  const session = await getAuth().api.getSession({ headers: await headers() });
  if (session === null) return new Response("Unauthorized", { status: 401 });
  const result = await getMaterials().readMaterialFile(session.user.id, uploadId);
  if (!result.ok) return new Response("Not found", { status: result.error.code === "storage_unavailable" ? 503 : 404 });
  const ascii = result.value.fileName.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  const disposition = showPdf && result.value.mimeType === "application/pdf" ? "inline" : "attachment";
  return new Response(Buffer.from(result.value.bytes), {
    headers: {
      "Content-Type": result.value.mimeType,
      "Content-Disposition": `${disposition}; filename="${ascii}"`,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-store",
    },
  });
}

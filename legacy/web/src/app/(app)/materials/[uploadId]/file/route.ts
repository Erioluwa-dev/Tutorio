import { materialFileResponse } from "@/lib/material-file-response";

/** Citations can open an owned PDF in the browser. Other file types remain downloads. */
export async function GET(_request: Request, { params }: { params: Promise<{ uploadId: string }> }): Promise<Response> {
  const { uploadId } = await params;
  return materialFileResponse(uploadId, true);
}

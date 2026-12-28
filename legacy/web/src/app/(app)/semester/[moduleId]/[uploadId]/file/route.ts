import { materialFileResponse } from "@/lib/material-file-response";

export async function GET(_request: Request, { params }: { params: Promise<{ moduleId: string; uploadId: string }> }): Promise<Response> {
  const { uploadId } = await params;
  return materialFileResponse(uploadId);
}

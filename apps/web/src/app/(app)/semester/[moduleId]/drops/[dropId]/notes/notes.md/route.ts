import { headers } from "next/headers";
import { getAuth, getDropNotes } from "@/lib/server";
import { dropNotesExport } from "@/lib/drops-actions";

export async function GET(_request: Request, { params }: { params: Promise<{ moduleId: string; dropId: string }> }): Promise<Response> {
  const session = await getAuth().api.getSession({ headers: await headers() });
  if (session === null) return new Response("Sign in to export class notes.", { status: 401 });
  const { dropId } = await params;
  return dropNotesExport(getDropNotes(), session.user.id, dropId);
}

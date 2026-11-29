"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { linkMarkScheme } from "@tutorio/learning";
import { z } from "zod";
import { getAuth, getJobRunner, getKeyDeps } from "./server";

const id = z.string().trim().min(1).max(200);
const linkSchema = z.object({ uploadId: id, paperId: id, moduleId: id });

/**
 * "Which past paper is this for?" (E-007, D-22). Links the student's mark-scheme upload to one of their own papers and
 * starts the matching. The service checks ownership and that both belong to the same course; the user id comes from
 * the session, never from the form.
 */
export async function linkMarkSchemeAction(formData: FormData): Promise<void> {
  const session = await getAuth().api.getSession({ headers: await headers() });
  if (session === null) redirect("/sign-in");
  const parsed = linkSchema.safeParse({ uploadId: formData.get("uploadId"), paperId: formData.get("paperId"), moduleId: formData.get("moduleId") });
  if (!parsed.success) return;
  const result = await linkMarkScheme(getKeyDeps(), session.user.id, parsed.data.uploadId, parsed.data.paperId);
  if (result.ok) {
    try {
      after(async () => {
        await getJobRunner().tick({ limit: 5, budgetMs: 50_000 });
      });
    } catch {
      // Outside a request scope the cron picks the job up.
    }
  }
  revalidatePath(`/semester/${parsed.data.moduleId}`);
}

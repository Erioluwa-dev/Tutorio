"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getAuth, getModules } from "@/lib/server";

export async function startExamPlanSession(moduleId: string, conceptId: string): Promise<void> {
  const session = await getAuth().api.getSession({ headers: await headers() });
  if (!session) redirect("/sign-in");
  const result = await getModules().startModuleSession(session.user.id, moduleId, conceptId);
  if (!result.ok) redirect(`/semester/${moduleId}`);
  if ("sessionId" in result.value) redirect(`/learn/${result.value.sessionId}`);
  redirect(`/semester/${moduleId}`);
}

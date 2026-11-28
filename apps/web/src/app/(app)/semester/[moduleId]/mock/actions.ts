"use server";

import { getAuth, getDb, getMocks } from "@/lib/server";
import { getMock } from "@tutorio/db";
import { headers } from "next/headers";
import { redirect } from "next/navigation";

export async function startMockAction(moduleId: string) {
  const session = await getAuth().api.getSession({ headers: await headers() });
  if (!session) redirect("/sign-in");

  const result = await getMocks().start(session.user.id, moduleId);
  if (!result.ok) {
    redirect(`/semester/${encodeURIComponent(moduleId)}/mock?error=${encodeURIComponent(result.error.message)}`);
  }
  if (!result.value.mockId) {
    const shortage = result.value.shortage;
    if (!shortage) redirect(`/semester/${encodeURIComponent(moduleId)}/mock?error=Could%20not%20start%20mock`);

    const query = new URLSearchParams({
      shortage: String(shortage.total),
      ...Object.fromEntries(Object.entries(shortage.byStatus).map(([key, count]) => [key, String(count)])),
    });
    redirect(`/semester/${encodeURIComponent(moduleId)}/mock?${query.toString()}`);
  }
  redirect(`/semester/${encodeURIComponent(moduleId)}/mock/${encodeURIComponent(result.value.mockId)}`);
}

async function authorizedMock(moduleId: string, mockId: string) {
  const session = await getAuth().api.getSession({ headers: await headers() });
  if (!session) redirect("/sign-in");

  const owned = await getMock(getDb(), session.user.id, mockId);
  if (!owned || owned.exam.moduleId !== moduleId) redirect("/semester");
  return session.user.id;
}

function mockPath(moduleId: string, mockId: string, query = "") {
  const suffix = query === "" ? "" : `?${query}`;
  return `/semester/${encodeURIComponent(moduleId)}/mock/${encodeURIComponent(mockId)}${suffix}`;
}

export async function saveMockAnswerAction(
  moduleId: string,
  mockId: string,
  position: number,
  formData: FormData,
) {
  const userId = await authorizedMock(moduleId, mockId);
  const field = formData.get("response");
  if (typeof field !== "string") {
    redirect(`${mockPath(moduleId, mockId, `q=${String(position)}&error=Invalid%20answer`)}`);
  }

  const result = await getMocks().saveAnswer(userId, mockId, position, field);
  if (!result.ok) {
    const query = new URLSearchParams({ q: String(position), error: result.error.message });
    redirect(mockPath(moduleId, mockId, query.toString()));
  }
  redirect(mockPath(moduleId, mockId, `q=${String(position)}`));
}

export async function toggleMockFlagAction(
  moduleId: string,
  mockId: string,
  position: number,
  flagged: boolean,
) {
  const userId = await authorizedMock(moduleId, mockId);
  const result = await getMocks().toggleFlag(userId, mockId, position, flagged);
  if (!result.ok) {
    const query = new URLSearchParams({ q: String(position), error: result.error.message });
    redirect(mockPath(moduleId, mockId, query.toString()));
  }
  redirect(mockPath(moduleId, mockId, `q=${String(position)}`));
}

export async function submitMockAction(moduleId: string, mockId: string) {
  const userId = await authorizedMock(moduleId, mockId);
  const result = await getMocks().submit(userId, mockId);
  if (!result.ok) {
    redirect(mockPath(moduleId, mockId, `error=${encodeURIComponent(result.error.message)}`));
  }
  redirect(mockPath(moduleId, mockId));
}

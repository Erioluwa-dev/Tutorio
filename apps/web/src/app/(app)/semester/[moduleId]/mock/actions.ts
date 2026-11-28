"use server";

import { getAuth, getDb, getMocks } from "@/lib/server";
import { getMock } from "@tutorio/db";
import { headers } from "next/headers";
import { redirect } from "next/navigation";

export async function startMockAction(moduleId:string) {
  const session=await getAuth().api.getSession({headers:await headers()});
  if(!session)redirect("/sign-in");
  const result=await getMocks().start(session.user.id,moduleId);
  if(!result.ok)redirect(`/semester/${encodeURIComponent(moduleId)}/mock?error=${encodeURIComponent(result.error.message)}`);
  if(!result.value.mockId) {
    const {total,byStatus}=result.value.shortage!;
    const query=new URLSearchParams({shortage:String(total),...Object.fromEntries(Object.entries(byStatus).map(([k,v])=>[k,String(v)]))});
    redirect(`/semester/${encodeURIComponent(moduleId)}/mock?${query.toString()}`);
  }
  redirect(`/semester/${encodeURIComponent(moduleId)}/mock/${encodeURIComponent(result.value.mockId)}`);
}

async function authorizedMock(moduleId:string,mockId:string) {
  const session=await getAuth().api.getSession({headers:await headers()});
  if(!session)redirect("/sign-in");
  const owned=await getMock(getDb(),session.user.id,mockId);
  if(!owned||owned.exam.moduleId!==moduleId)redirect("/semester");
  return {userId:session.user.id};
}

export async function saveMockAnswerAction(moduleId:string,mockId:string,position:number,formData:FormData) {
  const {userId}=await authorizedMock(moduleId,mockId);
  const response=String(formData.get("response")??"");
  const saved=await getMocks().saveAnswer(userId,mockId,position,response);
  if(!saved.ok)redirect(`/semester/${encodeURIComponent(moduleId)}/mock/${encodeURIComponent(mockId)}?q=${position}&error=${encodeURIComponent(saved.error.message)}`);
  redirect(`/semester/${encodeURIComponent(moduleId)}/mock/${encodeURIComponent(mockId)}?q=${position}`);
}
export async function toggleMockFlagAction(moduleId:string,mockId:string,position:number,flagged:boolean) {
  const {userId}=await authorizedMock(moduleId,mockId);
  const changed=await getMocks().toggleFlag(userId,mockId,position,flagged);
  if(!changed.ok)redirect(`/semester/${encodeURIComponent(moduleId)}/mock/${encodeURIComponent(mockId)}?q=${position}&error=${encodeURIComponent(changed.error.message)}`);
  redirect(`/semester/${encodeURIComponent(moduleId)}/mock/${encodeURIComponent(mockId)}?q=${position}`);
}
export async function submitMockAction(moduleId:string,mockId:string) {
  const {userId}=await authorizedMock(moduleId,mockId);
  const submitted=await getMocks().submit(userId,mockId);
  if(!submitted.ok)redirect(`/semester/${encodeURIComponent(moduleId)}/mock/${encodeURIComponent(mockId)}?error=${encodeURIComponent(submitted.error.message)}`);
  redirect(`/semester/${encodeURIComponent(moduleId)}/mock/${encodeURIComponent(mockId)}`);
}

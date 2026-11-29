import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { canGrant, type Reviewer } from "@tutorio/core";
import { getActiveTeacherRole, type Db } from "@tutorio/db";
import { isAdmin } from "./admin";
import { getAuth, getDb } from "./server";

type Session = { user: { id: string; email: string } } | null;

export async function resolveReviewer(db: Db, session: Session, env: Record<string, string | undefined>): Promise<Reviewer | null> {
  if (session === null) return null;
  const { id, email } = session.user;
  if (isAdmin(email, env)) return { kind: "admin", userId: id, email };
  return getActiveTeacherRole(db, id);
}

export async function requireReviewer(): Promise<Reviewer> {
  const session = await getAuth().api.getSession({ headers: await headers() });
  const reviewer = await resolveReviewer(getDb(), session, process.env);
  if (reviewer === null) notFound();
  return reviewer;
}

export async function requireAdminReviewer(): Promise<Extract<Reviewer, { kind: "admin" }>> {
  const reviewer = await requireReviewer();
  if (!canGrant(reviewer)) notFound();
  return reviewer;
}

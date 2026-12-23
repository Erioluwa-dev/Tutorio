import { and, asc, desc, eq, isNull, sql } from "drizzle-orm";
import { canGrant, type Reviewer } from "@tutorio/core";
import type { Db } from "../client";
import { module, user } from "../schema";
import { userRole } from "../schema/roles";
import { newId } from "./ids";

type Teacher = Extract<Reviewer, { kind: "teacher" }>;

/** Lock the active grant during a decision so revocation and the action have a definite order. */
export async function getActiveTeacherRole(db: Db, userId: string, lock = false): Promise<Teacher | null> {
  const query = db.select({ institution: userRole.institution, moduleCodes: userRole.moduleCodes })
    .from(userRole)
    .where(and(eq(userRole.userId, userId), isNull(userRole.revokedAt)));
  const [scope] = await (lock ? query.for("share") : query);
  return scope === undefined ? null : { kind: "teacher", userId, ...scope };
}

type GrantOutcome = "granted" | "already_granted" | "account_not_found" | "invalid_scope" | "not_allowed";

export async function grantTeacherRole(
  db: Db,
  reviewer: Reviewer,
  email: string,
  institution: string,
  moduleCodes: readonly string[] | null,
  now: Date,
): Promise<GrantOutcome> {
  if (!canGrant(reviewer)) return "not_allowed";
  const institutionCode = institution.trim().toUpperCase();
  const codes = moduleCodes === null ? null : [...new Set(moduleCodes.map((code) => code.trim().toUpperCase()))].sort();
  const accounts = await db.select({ id: user.id }).from(user)
    .where(eq(sql`lower(${user.email})`, email.trim().toLowerCase())).limit(2);
  const account = accounts[0];
  if (accounts.length !== 1 || account === undefined) return "account_not_found";
  const modules = await db.select({ code: module.code }).from(module).where(and(isNull(module.ownerUserId), eq(module.institution, institutionCode)));
  if (modules.length === 0 || (codes !== null && (codes.length === 0 || codes.some((code) => !modules.some((row) => row.code === code))))) {
    return "invalid_scope";
  }
  const inserted = await db.insert(userRole).values({
    id: newId(),
    userId: account.id,
    role: "teacher",
    institution: institutionCode,
    moduleCodes: codes,
    grantedBy: reviewer.email,
    grantedAt: now,
  }).onConflictDoNothing().returning({ id: userRole.id });
  return inserted.length === 0 ? "already_granted" : "granted";
}

export async function revokeTeacherRole(db: Db, reviewer: Reviewer, grantId: string, now: Date): Promise<boolean> {
  if (!canGrant(reviewer)) return false;
  const rows = await db.update(userRole).set({ revokedAt: now, revokedBy: reviewer.email })
    .where(and(eq(userRole.id, grantId), isNull(userRole.revokedAt)))
    .returning({ id: userRole.id });
  return rows.length > 0;
}

export async function listTeacherGrants(db: Db, reviewer: Reviewer) {
  if (!canGrant(reviewer)) return [];
  return db.select({
    id: userRole.id,
    email: user.email,
    institution: userRole.institution,
    moduleCodes: userRole.moduleCodes,
    grantedAt: userRole.grantedAt,
    grantedBy: userRole.grantedBy,
    revokedAt: userRole.revokedAt,
    revokedBy: userRole.revokedBy,
  })
    .from(userRole)
    .innerJoin(user, eq(user.id, userRole.userId))
    .orderBy(sql`${userRole.revokedAt} IS NOT NULL`, desc(userRole.grantedAt), asc(userRole.id));
}

export async function listTeacherInstitutions(db: Db, reviewer: Reviewer): Promise<string[]> {
  if (!canGrant(reviewer)) return [];
  const rows = await db.selectDistinct({ institution: module.institution }).from(module).where(isNull(module.ownerUserId)).orderBy(asc(module.institution));
  return rows.map(({ institution }) => institution);
}

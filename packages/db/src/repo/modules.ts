import { and, asc, eq, gt, inArray, isNull, or, sql } from "drizzle-orm";
import type { Db } from "../client";
import { course, curriculum, customModuleLog, module, moduleEnrolment, user } from "../schema";
import { moduleCourse, moduleCurriculum } from "../schema/modules-map";
import { newId } from "./ids";

export type ModuleRow = typeof module.$inferSelect;
/** A module as written in seed data: everything except the generated id and timestamp. */
export type ModuleSeedInput = Omit<typeof module.$inferInsert, "id" | "createdAt">;

export interface ModuleFilter {
  institution: string;
  level: number;
  semester: ModuleRow["semester"];
}

export interface EnrolledModule {
  enrolmentId: string;
  enrolledAt: Date;
  module: ModuleRow;
}

export type EnrolOutcome = "enrolled" | "already_enrolled" | "not_found";

/**
 * Idempotent: a module is matched by institution and code, so re-seeding refreshes its details in place and keeps
 * its id (and so every student's enrolment).
 */
export async function seedModules(db: Db, seeds: readonly ModuleSeedInput[]): Promise<void> {
  if (seeds.length === 0) return;
  await db.transaction(async (tx) => {
    for (const s of seeds) {
      await tx
        .insert(module)
        .values({ ...s, id: newId() })
        .onConflictDoUpdate({
          target: [module.institution, module.code],
          // Only the catalogue is seeded; a student's custom module has its own unique index.
          targetWhere: isNull(module.ownerUserId),
          set: {
            programme: s.programme,
            level: s.level,
            semester: s.semester,
            title: s.title,
            units: s.units ?? null,
            kind: s.kind ?? null,
            topics: s.topics,
            domain: s.domain,
          },
        });
    }
  });
}

/** The catalogue only: a student's custom module (CD-008) is never listed for anyone else, or for its owner here. */
export async function listModules(db: Db, filter: ModuleFilter): Promise<ModuleRow[]> {
  return db
    .select()
    .from(module)
    .where(and(isNull(module.ownerUserId), eq(module.institution, filter.institution), eq(module.level, filter.level), eq(module.semester, filter.semester)))
    .orderBy(asc(module.code));
}

export async function getModule(db: Db, moduleId: string): Promise<ModuleRow | null> {
  const [row] = await db.select().from(module).where(eq(module.id, moduleId));
  return row ?? null;
}

/** True when the student may see the module: it is in the catalogue, or it is theirs. */
export const visibleToUser = (userId: string) => or(isNull(module.ownerUserId), eq(module.ownerUserId, userId));

/** The owner-aware read: a custom module is null for every student but its owner (as if it did not exist). */
export async function getModuleForUser(db: Db, userId: string, moduleId: string): Promise<ModuleRow | null> {
  const [row] = await db.select().from(module).where(and(eq(module.id, moduleId), visibleToUser(userId)));
  return row ?? null;
}

/** Serializes sharing, upload removal and human key review before they lock questions. */
export async function lockModuleRowsTx(tx: Db, moduleIds: readonly string[]): Promise<void> {
  if (moduleIds.length === 0) return;
  await tx.select({ id: module.id }).from(module)
    .where(inArray(module.id, [...new Set(moduleIds)]))
    .orderBy(asc(module.id)).for("no key update");
}

/** Enrolling twice is a no-op, so a double click or a stale page changes nothing. */
export async function enrolInModule(db: Db, userId: string, moduleId: string): Promise<EnrolOutcome> {
  if ((await getModuleForUser(db, userId, moduleId)) === null) return "not_found";
  const inserted = await db
    .insert(moduleEnrolment)
    .values({ id: newId(), userId, moduleId })
    .onConflictDoNothing()
    .returning({ id: moduleEnrolment.id });
  return inserted.length > 0 ? "enrolled" : "already_enrolled";
}

/** True when an enrolment was removed; false when the student was not enrolled. */
export async function unenrolFromModule(db: Db, userId: string, moduleId: string): Promise<boolean> {
  const removed = await db
    .delete(moduleEnrolment)
    .where(and(eq(moduleEnrolment.userId, userId), eq(moduleEnrolment.moduleId, moduleId)))
    .returning({ id: moduleEnrolment.id });
  return removed.length > 0;
}

/** The student's enrolments with their modules, ordered by module code. Scoped to the student. */
export async function listEnrolments(db: Db, userId: string): Promise<EnrolledModule[]> {
  const rows = await db
    .select({ enrolmentId: moduleEnrolment.id, enrolledAt: moduleEnrolment.createdAt, module })
    .from(moduleEnrolment)
    .innerJoin(module, eq(module.id, moduleEnrolment.moduleId))
    .where(and(eq(moduleEnrolment.userId, userId), visibleToUser(userId)))
    .orderBy(asc(module.code));
  return rows;
}

/** Enrols the student in every compulsory module of the semester they are not already in. Returns how many were added. */
export async function enrolInCompulsory(db: Db, userId: string, filter: ModuleFilter): Promise<number> {
  const compulsory = await db
    .select({ id: module.id })
    .from(module)
    .where(
      and(
        isNull(module.ownerUserId),
        eq(module.institution, filter.institution),
        eq(module.level, filter.level),
        eq(module.semester, filter.semester),
        eq(module.kind, "compulsory"),
      ),
    );
  if (compulsory.length === 0) return 0;
  const inserted = await db
    .insert(moduleEnrolment)
    .values(compulsory.map((m) => ({ id: newId(), userId, moduleId: m.id })))
    .onConflictDoNothing()
    .returning({ id: moduleEnrolment.id });
  return inserted.length;
}

export interface NewCustomModule {
  institution: string;
  code: string;
  title: string;
  level: number;
  semester: ModuleRow["semester"];
  units: number | null;
  domain: string;
}

export type CreateCustomModuleOutcome =
  | { ok: true; module: ModuleRow }
  | { ok: false; code: "daily_cap" | "duplicate" };

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Creates a student's own module and enrols them, in one transaction. The student's row is locked so two requests
 * cannot both pass the daily cap; `programme` is fixed text because a custom module belongs to no catalogue programme.
 */
export async function insertCustomModule(db: Db, userId: string, input: NewCustomModule, maxPerDay: number, now: Date): Promise<CreateCustomModuleOutcome> {
  return db.transaction(async (tx) => {
    await tx.select({ id: user.id }).from(user).where(eq(user.id, userId)).for("update");
    const [{ n } = { n: 0 }] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(customModuleLog)
      .where(and(eq(customModuleLog.userId, userId), gt(customModuleLog.createdAt, new Date(now.getTime() - DAY_MS))));
    if (n >= maxPerDay) return { ok: false, code: "daily_cap" } as const;
    const [existing] = await tx
      .select({ id: module.id })
      .from(module)
      .where(and(eq(module.ownerUserId, userId), eq(module.institution, input.institution), eq(module.code, input.code)));
    if (existing !== undefined) return { ok: false, code: "duplicate" } as const;
    const [row] = await tx
      .insert(module)
      .values({ id: newId(), programme: "Custom", topics: [], ownerUserId: userId, ...input, createdAt: now })
      .returning();
    if (row === undefined) throw new Error("custom module insert returned no row");
    await tx.insert(moduleEnrolment).values({ id: newId(), userId, moduleId: row.id });
    // The cap counts this log, not the module rows, so deleting a module does not give the slot back.
    await tx.insert(customModuleLog).values({ id: newId(), userId, createdAt: now });
    return { ok: true, module: row } as const;
  });
}

/** Every custom module the student made, by code: the "Your course" rows of My semester (they are not in the catalogue list). */
export async function listOwnedCustomModules(db: Db, userId: string): Promise<ModuleRow[]> {
  return db.select().from(module).where(eq(module.ownerUserId, userId)).orderBy(asc(module.code));
}

/** The student's own custom module, or null (also for a catalogue module or someone else's). */
export async function getOwnedCustomModule(db: Db, userId: string, moduleId: string): Promise<ModuleRow | null> {
  const [row] = await db.select().from(module).where(and(eq(module.id, moduleId), eq(module.ownerUserId, userId)));
  return row ?? null;
}

/**
 * Deletes the module with its private map (CD-008), in one transaction: the student's course on it first (a course holds its
 * curriculum without cascade), then the curriculum, then the module row, which cascades the rest. Owner only; true when
 * a row was removed. Stored files go first, elsewhere.
 */
export async function deleteCustomModuleRow(db: Db, userId: string, moduleId: string): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [owned] = await tx.select({ id: module.id }).from(module).where(and(eq(module.id, moduleId), eq(module.ownerUserId, userId))).for("update");
    if (owned === undefined) return false;
    const [link] = await tx.select({ curriculumId: moduleCurriculum.curriculumId }).from(moduleCurriculum).where(eq(moduleCurriculum.moduleId, moduleId));
    const courses = await tx.select({ id: moduleCourse.courseId }).from(moduleCourse).where(eq(moduleCourse.moduleId, moduleId));
    if (courses.length > 0) await tx.delete(course).where(inArray(course.id, courses.map((c) => c.id)));
    await tx.delete(module).where(eq(module.id, moduleId));
    if (link !== undefined) await tx.delete(curriculum).where(and(eq(curriculum.id, link.curriculumId), eq(curriculum.ownerUserId, userId)));
    return true;
  });
}

import { and, asc, eq, inArray } from "drizzle-orm";
import type { Db } from "../client";
import { module, moduleEnrolment } from "../schema";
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

/** Modules for one institution, level and semester, ordered by code. */
export async function listModules(db: Db, filter: ModuleFilter): Promise<ModuleRow[]> {
  return db
    .select()
    .from(module)
    .where(and(eq(module.institution, filter.institution), eq(module.level, filter.level), eq(module.semester, filter.semester)))
    .orderBy(asc(module.code));
}

export async function getModule(db: Db, moduleId: string): Promise<ModuleRow | null> {
  const [row] = await db.select().from(module).where(eq(module.id, moduleId));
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
  if ((await getModule(db, moduleId)) === null) return "not_found";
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
    .where(eq(moduleEnrolment.userId, userId))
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

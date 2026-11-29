import { enrolInCompulsory, enrolInModule, unenrolFromModule, type Db, type ModuleFilter, type ModuleRow } from "@tutorio/db";
import { z } from "zod";
import type { Outcome } from "./learning-actions";

/** The one semester the "My semester" screen shows for now: UNILAG Computer Science, 100 level, first semester. */
export const CURRENT_SEMESTER = {
  institution: "UNILAG",
  institutionName: "University of Lagos (UNILAG)",
  programme: "Computer Science",
  level: 100,
  semester: "first",
} as const satisfies ModuleFilter & { institutionName: string; programme: string };

export const semesterFilter: ModuleFilter = {
  institution: CURRENT_SEMESTER.institution,
  level: CURRENT_SEMESTER.level,
  semester: CURRENT_SEMESTER.semester,
};

const INVALID = "Please try again.";
const NOT_FOUND = "We could not find that course. It may have been removed.";

const id = z.string().trim().min(1).max(200);
const moduleSchema = z.object({ moduleId: id });

export interface SemesterSummary {
  enrolledCount: number;
  totalCount: number;
  /** Units across the enrolled courses; a course with unknown units adds nothing. */
  enrolledUnits: number;
  /** Compulsory courses the student is not yet enrolled in. */
  missingCompulsory: number;
}

/** Totals for the semester shown, counting only the listed modules (an enrolment elsewhere never inflates them). */
export function summariseSemester(modules: readonly ModuleRow[], enrolledIds: ReadonlySet<string>): SemesterSummary {
  const enrolled = modules.filter((m) => enrolledIds.has(m.id));
  return {
    enrolledCount: enrolled.length,
    totalCount: modules.length,
    enrolledUnits: enrolled.reduce((n, m) => n + (m.units ?? 0), 0),
    missingCompulsory: modules.filter((m) => m.kind === "compulsory" && !enrolledIds.has(m.id)).length,
  };
}

export const unitsLabel = (units: number | null): string => (units === null ? "Units to be confirmed" : `${String(units)} ${units === 1 ? "unit" : "units"}`);

// --- Testable operations: userId + untrusted input. The user id only ever comes from the server-side session. ---

export async function enrolFlow(db: Db, userId: string, raw: unknown): Promise<Outcome<null>> {
  const parsed = moduleSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, message: INVALID };
  const result = await enrolInModule(db, userId, parsed.data.moduleId);
  // Already enrolled is fine: the student ends up where they asked to be.
  return result === "not_found" ? { ok: false, message: NOT_FOUND } : { ok: true, value: null };
}

export async function unenrolFlow(db: Db, userId: string, raw: unknown): Promise<Outcome<null>> {
  const parsed = moduleSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, message: INVALID };
  await unenrolFromModule(db, userId, parsed.data.moduleId);
  return { ok: true, value: null };
}

/** Returns how many courses were newly added. */
export async function enrolAllCompulsoryFlow(db: Db, userId: string): Promise<Outcome<number>> {
  return { ok: true, value: await enrolInCompulsory(db, userId, semesterFilter) };
}

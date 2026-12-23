import type { Domain } from "@tutorio/core";
import { deleteCustomModuleRow, getOwnedCustomModule, insertCustomModule, listClassDrops, type Db, type ModuleRow } from "@tutorio/db";
import { enabledDomainsFor } from "../generation";
import type { MaterialsService } from "../materials";

/** Each custom module can cost planner calls, so a student may start only a few a day (D-43). */
export const MAX_CUSTOM_MODULES_PER_DAY = 3;
const MAX_INSTITUTION = 80;
const MAX_CODE = 20;
const MAX_TITLE = 120;
const MAX_UNITS = 30;
const LEVELS: readonly number[] = [100, 200, 300, 400, 500, 600];
/** Tried in order when the student names no subject: the first one this deployment teaches. */
const DEFAULT_DOMAINS: readonly Domain[] = ["computing", "programming"];

export interface CustomModuleInput {
  institution: string;
  code: string;
  title: string;
  level: number;
  semester: string;
  units?: number | null;
  domain?: string;
}

export type CreateCustomModuleResult =
  | { ok: true; module: ModuleRow }
  | { ok: false; code: "invalid" | "invalid_domain" | "daily_cap" | "duplicate"; field?: string };

export type DeleteCustomModuleResult = { ok: true } | { ok: false; code: "not_found" | "storage_unavailable" };

export interface CustomModuleOptions {
  db: Db;
  materials: Pick<MaterialsService, "deleteDrop" | "deleteAllModuleMaterials">;
  now: () => Date;
  /** The domains this deployment teaches; defaults to `enabledDomainsFor()`, which holds back unreleased ones in production (E-016). */
  enabledDomains?: readonly Domain[];
}

export function createCustomModuleService(opts: CustomModuleOptions) {
  const { db } = opts;

  /** Trimmed, capped fields; the first bad field is named so the form can point at it. */
  async function create(userId: string, input: CustomModuleInput): Promise<CreateCustomModuleResult> {
    const institution = input.institution.trim();
    const code = input.code.trim();
    const title = input.title.trim();
    if (institution === "" || institution.length > MAX_INSTITUTION) return { ok: false, code: "invalid", field: "institution" };
    if (code === "" || code.length > MAX_CODE) return { ok: false, code: "invalid", field: "code" };
    if (title === "" || title.length > MAX_TITLE) return { ok: false, code: "invalid", field: "title" };
    if (!LEVELS.includes(input.level)) return { ok: false, code: "invalid", field: "level" };
    if (input.semester !== "first" && input.semester !== "second") return { ok: false, code: "invalid", field: "semester" };
    const units = input.units ?? null;
    if (units !== null && (!Number.isInteger(units) || units < 0 || units > MAX_UNITS)) return { ok: false, code: "invalid", field: "units" };

    const enabled = opts.enabledDomains ?? enabledDomainsFor();
    const requested = input.domain?.trim() ?? "";
    // "other" is always allowed: it is the honest answer for a subject nobody teaches yet, and its map is refused later.
    if (requested !== "" && requested !== "other" && !enabled.some((d) => d === requested)) return { ok: false, code: "invalid_domain", field: "domain" };
    const domain = requested !== "" ? requested : (DEFAULT_DOMAINS.find((d) => enabled.includes(d)) ?? "other");

    const out = await insertCustomModule(db, userId, { institution, code, title, level: input.level, semester: input.semester, units, domain }, MAX_CUSTOM_MODULES_PER_DAY, opts.now());
    return out;
  }

  /** Stored files go first: a file that cannot be removed keeps the module, so the delete can be retried. */
  async function remove(userId: string, moduleId: string): Promise<DeleteCustomModuleResult> {
    if ((await getOwnedCustomModule(db, userId, moduleId)) === null) return { ok: false, code: "not_found" };
    for (const drop of await listClassDrops(db, userId, moduleId)) {
      const out = await opts.materials.deleteDrop(userId, drop.id);
      if (!out.ok && out.error.code !== "not_found") return { ok: false, code: "storage_unavailable" };
    }
    await opts.materials.deleteAllModuleMaterials(userId, moduleId);
    return (await deleteCustomModuleRow(db, userId, moduleId)) ? { ok: true } : { ok: false, code: "not_found" };
  }

  return { create, delete: remove };
}

export type CustomModuleService = ReturnType<typeof createCustomModuleService>;

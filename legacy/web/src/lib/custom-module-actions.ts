import { MAX_CUSTOM_MODULES_PER_DAY, type CustomModuleService } from "@tutorio/learning";
import type { Outcome } from "./learning-actions";

const FIELD_MESSAGES: Record<string, string> = {
  institution: "Please enter your school, up to 80 characters.",
  code: "Please enter the course code, for example MTH101 (up to 20 characters).",
  title: "Please enter the course title, up to 120 characters.",
  level: "Please choose a level from 100 to 600.",
  semester: "Please choose first or second semester.",
  units: "Units must be a whole number from 0 to 30, or left empty.",
};

export const CUSTOM_MODULE_MESSAGES = {
  invalid: "Please check the course details and try again.",
  invalid_domain: "We cannot build that kind of course yet. Please check the details and try again.",
  daily_cap: `You have added ${String(MAX_CUSTOM_MODULES_PER_DAY)} courses today. You can add another tomorrow.`,
  duplicate: "You already have a course with that code at that school.",
  not_found: "We could not find that course. It may have been removed.",
  storage_unavailable: "We could not remove the saved files just now, so the course was kept. Please try again in a moment.",
  unreadable: "Please check the course details and try again.",
} as const;

/** Form fields arrive as strings; an empty units box means "not known". Anything unparseable is passed on as NaN for the service to reject by field. */
function toUnits(raw: unknown): number | null {
  if (typeof raw !== "string" || raw.trim() === "") return null;
  return Number(raw.trim());
}

export async function createCustomModuleFlow(service: CustomModuleService, userId: string, raw: Record<string, unknown>): Promise<Outcome<{ moduleId: string }>> {
  // formToObject drops empty boxes, so a missing field is an empty one and gets its own field message from the service.
  const text = (key: string): string => {
    const value = raw[key];
    return typeof value === "string" ? value : "";
  };
  const result = await service.create(userId, { institution: text("institution"), code: text("code"), title: text("title"), level: Number(text("level")), semester: text("semester"), units: toUnits(raw["units"]) });
  if (result.ok) return { ok: true, value: { moduleId: result.module.id } };
  const fieldMessage = result.code === "invalid" && result.field !== undefined ? FIELD_MESSAGES[result.field] : undefined;
  return { ok: false, message: fieldMessage ?? CUSTOM_MODULE_MESSAGES[result.code] };
}

export async function deleteCustomModuleFlow(service: CustomModuleService, userId: string, moduleId: unknown): Promise<Outcome<null>> {
  if (typeof moduleId !== "string" || moduleId.trim() === "") return { ok: false, message: CUSTOM_MODULE_MESSAGES.unreadable };
  const result = await service.delete(userId, moduleId.trim());
  return result.ok ? { ok: true, value: null } : { ok: false, message: CUSTOM_MODULE_MESSAGES[result.code] };
}

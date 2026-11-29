import type { MasteryState } from "./mastery";
import { studyPriority } from "./blueprint";

export interface ModulePlanInput {
  moduleId: string;
  code: string;
  title: string;
  units: number | null;
  examAt: Date | null;
  concepts: readonly { conceptId: string; name: string; weight: number; state: MasteryState }[];
}
export interface PlanPick {
  moduleId: string; code: string; title: string; conceptId: string; conceptName: string;
  weight: number; state: MasteryState; units: number | null; examAt: Date | null; daysUntilExam: number | null; priority: number; reason: string;
  conceptCount: number;
}
const lagosDate = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos", year: "numeric", month: "2-digit", day: "2-digit" });

/** Whole calendar days in Lagos. A negative result means the exam time has passed. */
export function daysUntilExam(examAt: Date, now: Date): number {
  if (examAt.getTime() <= now.getTime()) return -1;
  const dayNumber = (date: Date) => {
    const parts = lagosDate.formatToParts(date);
    const part = (type: string) => Number(parts.find((item) => item.type === type)?.value);
    return Date.UTC(part("year"), part("month") - 1, part("day"));
  };
  return (dayNumber(examAt) - dayNumber(now)) / 86_400_000;
}

export function planReason(pick: PlanPick): string {
  const days = pick.daysUntilExam;
  const exam = days === null ? "has no exam date" : days === 0 ? "exam today" : `exam in ${String(days)} ${days === 1 ? "day" : "days"}`;
  const frequent = pick.weight >= 1.5 / Math.max(1, pick.conceptCount);
  const weak = ["UNKNOWN", "INTRODUCED", "REGRESSED", "DEVELOPING"].includes(pick.state);
  const topic = frequent
    ? `${pick.conceptName} comes up often${weak ? " and you're weak on it" : ""}.`
    : `${weak ? "Work on" : "Review"} ${pick.conceptName}.`;
  return `${pick.code} ${exam}, ${String(pick.units ?? 2)} units. ${topic} Start here.`;
}
export function semesterPlan(modules: ModulePlanInput[], now: Date): { startHere: PlanPick | null; ranked: PlanPick[] } {
  const ranked: PlanPick[] = [];
  for (const mod of modules) {
    const days = mod.examAt === null ? null : daysUntilExam(mod.examAt, now);
    if (days !== null && days < 0) continue;
    for (const c of mod.concepts) {
      const units = mod.units ?? 2;
      const urgency = days === null ? 0.35 : 1 / (1 + days / 7);
      const pick: PlanPick = { moduleId: mod.moduleId, code: mod.code, title: mod.title, conceptId: c.conceptId, conceptName: c.name, weight: c.weight, state: c.state, units: mod.units, examAt: mod.examAt, daysUntilExam: days, priority: studyPriority(c.weight, c.state) * units / 3 * urgency, reason: "", conceptCount: mod.concepts.length };
      pick.reason = planReason(pick);
      ranked.push(pick);
    }
  }
  ranked.sort((a, b) => b.priority - a.priority || a.code.localeCompare(b.code) || a.conceptId.localeCompare(b.conceptId));
  return { startHere: ranked[0] ?? null, ranked };
}

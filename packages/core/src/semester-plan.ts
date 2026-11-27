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
export function planReason(pick: PlanPick): string {
  const exam = pick.daysUntilExam === null ? "no exam date" : pick.daysUntilExam === 0 ? "exam today" : `exam in ${String(pick.daysUntilExam)} days`;
  const frequent = pick.weight >= 1.5 / Math.max(1, pick.conceptCount) ? "comes up often and " : "";
  const weak = ["UNKNOWN", "INTRODUCED", "REGRESSED", "DEVELOPING"].includes(pick.state) ? "you're weak on it" : "you've made progress on it";
  return `${pick.code} ${exam}, ${String(pick.units ?? 2)} units. ${pick.conceptName} ${frequent}${weak}. Start here.`;
}
export function semesterPlan(modules: ModulePlanInput[], now: Date): { startHere: PlanPick | null; ranked: PlanPick[] } {
  const ranked: PlanPick[] = [];
  const localDay = (date: Date) => {
    const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(date);
    const part = (type: string) => parts.find((item) => item.type === type)?.value ?? "00";
    return Date.UTC(Number(part("year")), Number(part("month")) - 1, Number(part("day")));
  };
  for (const mod of modules) {
    if (mod.examAt !== null && mod.examAt.getTime() <= now.getTime()) continue;
    const days = mod.examAt === null ? null : Math.floor((localDay(mod.examAt) - localDay(now)) / 86400000);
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

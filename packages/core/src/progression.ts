import type { MasteryAttempt, MasteryState } from "./mastery";

/**
 * Progression the learner can see and chase: a streak, a daily goal and milestones. Every one is earned by evidence
 * the mastery rules already trust (independent correct answers, mastery states), never by logging in, clicking or
 * time spent, so the motivation it creates always points at real learning.
 */

const DAY_MS = 86_400_000;

const counts = (a: MasteryAttempt): boolean => a.outcome !== "insufficient_evidence" && a.verification_tier !== "unverified";
/** The unit of progress: a correct answer with at most a nudge, the same bar the mastery rules use for "independent". */
export const isQualifying = (a: MasteryAttempt): boolean => counts(a) && a.outcome === "correct" && a.max_hint_level <= 1;

/** Calendar day in the learner's time zone, as a day number. `utcOffsetMinutes` is minutes ahead of UTC (e.g. 60 for UTC+1). */
export function dayNumber(iso: string, utcOffsetMinutes = 0): number {
  return Math.floor((Date.parse(iso) + utcOffsetMinutes * 60_000) / DAY_MS);
}

export interface Streak {
  /** Consecutive days, ending today or yesterday, with at least one qualifying answer. */
  current: number;
  longest: number;
  activeToday: boolean;
  /** The streak is alive but nothing qualifies yet today: one independent correct answer keeps it. */
  atRisk: boolean;
}

export function computeStreak(attempts: readonly MasteryAttempt[], now: string, utcOffsetMinutes = 0): Streak {
  const days = [...new Set(attempts.filter(isQualifying).map((a) => dayNumber(a.created_at, utcOffsetMinutes)))].sort((x, y) => x - y);
  const today = dayNumber(now, utcOffsetMinutes);
  let longest = 0;
  let run = 0;
  let prev: number | null = null;
  for (const d of days) {
    run = prev !== null && d === prev + 1 ? run + 1 : 1;
    longest = Math.max(longest, run);
    prev = d;
  }
  const last = days.at(-1);
  const alive = last === today || last === today - 1;
  return { current: alive ? run : 0, longest, activeToday: last === today, atRisk: alive && last !== today };
}

export interface DailyGoal {
  target: number;
  done: number;
  met: boolean;
}

/** Qualifying answers today against a small, achievable target. Due reviews raise the target, since they are the most valuable answers of the day. */
export function computeDailyGoal(attempts: readonly MasteryAttempt[], now: string, dueReviews: number, utcOffsetMinutes = 0): DailyGoal {
  const today = dayNumber(now, utcOffsetMinutes);
  const done = attempts.filter((a) => isQualifying(a) && dayNumber(a.created_at, utcOffsetMinutes) === today).length;
  const target = 3 + Math.min(Math.max(0, dueReviews), 2);
  return { target, done, met: done >= target };
}

export interface CourseStates {
  courseId: string;
  title: string;
  states: readonly MasteryState[];
}

export interface Milestone {
  id: string;
  label: string;
  description: string;
  earned: boolean;
  /** For a locked milestone, how close it is, e.g. "3 of 7 days". */
  progress: string | null;
}

const proficientOrBetter = (s: MasteryState): boolean => s === "PROFICIENT" || s === "MASTERED";

export interface MilestoneInput {
  attempts: readonly MasteryAttempt[];
  courses: readonly CourseStates[];
  streak: Streak;
}

export function computeMilestones({ attempts, courses, streak }: MilestoneInput): Milestone[] {
  const qualifying = attempts.filter(isQualifying);
  const states = courses.flatMap((c) => c.states);
  const proficient = states.filter(proficientOrBetter).length;
  const mastered = states.filter((s) => s === "MASTERED").length;
  const completeCourses = courses.filter((c) => c.states.length > 0 && c.states.every(proficientOrBetter)).length;
  const of = (have: number, need: number, unit: string): string => `${String(Math.min(have, need))} of ${String(need)} ${unit}`;
  const m = (id: string, label: string, description: string, have: number, need: number, unit: string): Milestone => ({
    id,
    label,
    description,
    earned: have >= need,
    progress: have >= need ? null : of(have, need, unit),
  });
  return [
    m("first-solo", "First solo answer", "A correct answer with no more than a nudge.", qualifying.length, 1, "answers"),
    m("new-situation", "Used it somewhere new", "Solved a transfer question on your own.", qualifying.filter((a) => a.is_transfer).length, 1, "questions"),
    m("first-proficient", "First concept proficient", "Two solo answers, one of them in a new situation.", proficient, 1, "concepts"),
    m("first-mastered", "Remembered a week later", "Passed a review at least 7 days after becoming proficient.", mastered, 1, "concepts"),
    m("streak-3", "3-day streak", "A solo correct answer three days in a row.", streak.longest, 3, "days"),
    m("streak-7", "7-day streak", "A solo correct answer every day for a week.", streak.longest, 7, "days"),
    m("solo-25", "25 solo answers", "Twenty-five correct answers on your own.", qualifying.length, 25, "answers"),
    m("five-proficient", "Five concepts proficient", "Proficient or better in five concepts.", proficient, 5, "concepts"),
    m("course-complete", "Course complete", "Every concept in a course proficient or better.", completeCourses, 1, "courses"),
    m("streak-30", "30-day streak", "A solo correct answer every day for a month.", streak.longest, 30, "days"),
  ];
}

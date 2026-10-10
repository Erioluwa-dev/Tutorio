import { VerificationTierSchema } from "@tutorio/core";
import { z } from "zod";

// Teacher-labelled evaluation set for answer-key quality. A teacher marks each question the pipeline produced as
// correct, incorrect or ambiguous (several defensible answers, or a flawed question). The gate answers one
// question: of the questions we would show students, what share has a key a teacher agrees with?

export const GOLDEN_SUBJECTS = ["maths", "physics", "chemistry", "biology"] as const;
export type GoldenSubject = (typeof GOLDEN_SUBJECTS)[number];

export const GoldenItemSchema = z.object({
  id: z.string().min(1),
  subject: z.enum(GOLDEN_SUBJECTS),
  syllabus_code: z.string().min(1),
  /** The tier the pipeline gave the question when it produced it. */
  tier: VerificationTierSchema,
  prompt: z.string().min(1),
  options: z.array(z.object({ id: z.string(), text: z.string() })).default([]),
  key: z.string().min(1),
  label: z.enum(["correct", "incorrect", "ambiguous"]),
  labelled_by: z.string().min(1),
  notes: z.string().optional(),
});
export type GoldenItem = z.infer<typeof GoldenItemSchema>;

export interface GoldenOptions {
  /** Shipped, labelled questions needed before the result means anything. */
  minSample: number;
  /** Required share of shipped questions a teacher marked correct. */
  target: number;
  /** A subject is checked on its own once it has this many shipped questions. */
  minPerSubject: number;
}

export const DEFAULT_GOLDEN_OPTIONS: GoldenOptions = { minSample: 200, target: 0.9, minPerSubject: 30 };

export interface GroupScore {
  shipped: number;
  correct: number;
  /** Null when nothing in the group was shipped. */
  precision: number | null;
}

export interface GoldenReport {
  /** "insufficient_data" when the sample is too small to judge, whatever the precision says. */
  verdict: "pass" | "fail" | "insufficient_data";
  overall: GroupScore;
  bySubject: Record<GoldenSubject, GroupScore>;
  byTier: Record<"computed" | "grounded" | "model_agreed", GroupScore>;
  /** Shipped questions whose key a teacher rejected, so they can be traced to a template or a card. */
  wrongKeys: string[];
  /** Why the verdict is not a pass. */
  problems: string[];
}

const SHIPPED_TIERS = ["computed", "grounded", "model_agreed"] as const;

const score = (items: readonly GoldenItem[]): GroupScore => {
  const correct = items.filter((i) => i.label === "correct").length;
  return { shipped: items.length, correct, precision: items.length === 0 ? null : correct / items.length };
};

/** Ambiguous counts against the key: a student cannot be fairly marked on a question with two defensible answers. */
export function scoreGolden(items: readonly GoldenItem[], options: GoldenOptions = DEFAULT_GOLDEN_OPTIONS): GoldenReport {
  const shipped = items.filter((i) => i.tier !== "unverified");
  const overall = score(shipped);
  const bySubject = Object.fromEntries(GOLDEN_SUBJECTS.map((s) => [s, score(shipped.filter((i) => i.subject === s))])) as Record<GoldenSubject, GroupScore>;
  const byTier = Object.fromEntries(SHIPPED_TIERS.map((t) => [t, score(shipped.filter((i) => i.tier === t))])) as GoldenReport["byTier"];

  const problems: string[] = [];
  if (overall.shipped < options.minSample) problems.push(`only ${String(overall.shipped)} shipped questions are labelled; ${String(options.minSample)} are needed`);
  if (overall.precision !== null && overall.precision < options.target) {
    problems.push(`overall precision ${(overall.precision * 100).toFixed(1)}% is below ${(options.target * 100).toFixed(0)}%`);
  }
  for (const subject of GOLDEN_SUBJECTS) {
    const s = bySubject[subject];
    if (s.shipped >= options.minPerSubject && s.precision !== null && s.precision < options.target) {
      problems.push(`${subject} precision ${(s.precision * 100).toFixed(1)}% is below ${(options.target * 100).toFixed(0)}%`);
    }
  }

  const failed = problems.some((p) => p.includes("precision"));
  const verdict = failed ? "fail" : overall.shipped < options.minSample ? "insufficient_data" : "pass";
  return { verdict, overall, bySubject, byTier, wrongKeys: shipped.filter((i) => i.label !== "correct").map((i) => i.id), problems };
}

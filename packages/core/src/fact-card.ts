import { z } from "zod";
import type { QuestionDraft } from "./generation";

// Fact cards (descriptive subjects): short, human-reviewed statements from a syllabus. A generated question may only
// be shown to students when its key follows from a card it cites, checked in code (verbatim span) and by a model
// that sees the card alone (entailment). Anything else goes to a teacher queue, never to a student.

export const FactCardSchema = z.object({
  id: z.string().min(1),
  syllabus_code: z.string().min(1),
  subject: z.string().min(1),
  text: z.string().min(1),
  version: z.string().min(1),
});
export type FactCard = z.infer<typeof FactCardSchema>;

export const ENTAILMENT_VERDICTS = ["entailed", "contradicted", "not_stated"] as const;
export type EntailmentVerdict = (typeof ENTAILMENT_VERDICTS)[number];

/** Spans shorter than this match almost any card, so they ground nothing. */
export const MIN_SPAN_CHARS = 12;

const squash = (s: string): string => s.replace(/\s+/g, " ").trim().toLowerCase();

/** True when `quote` is words that appear in the card, ignoring case and spacing. */
export function appearsIn(card: FactCard, quote: string): boolean {
  const q = squash(quote);
  return q.length >= MIN_SPAN_CHARS && squash(card.text).includes(q);
}

/** What the key claims, in words a judge can compare with a card: the correct option, or the exact answer. */
export function claimedAnswer(d: Pick<QuestionDraft, "kind" | "options" | "answer">): string {
  if (d.kind !== "multiple_choice") return d.answer.trim();
  return d.options.find((o) => o.id === d.answer)?.text.trim() ?? "";
}

export interface GroundedDraft {
  draft: QuestionDraft;
  card_id: string;
  /** Words copied from the card that state the answer. */
  span: string;
}

export type ReviewReason = "not_stated" | "contradicted" | "no_judgment" | "quote_not_in_card";

/** A question the pipeline could not confirm: a teacher decides, and students never see it before then. */
export interface ReviewItem extends GroundedDraft {
  reason: ReviewReason;
}

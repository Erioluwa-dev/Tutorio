import {
  appearsIn,
  claimedAnswer,
  draftProblems,
  type FactCard,
  type GroundedDraft,
  type Question,
  type QuestionDraft,
  type ReviewItem,
} from "@tutorio/core";
import { EntailmentSchema, FactExaminerSchema, ROLES, type FactExaminerOutput } from "./agents";
import { leaksAnswer } from "./checks";
import { runAgent, type Env, type Scope } from "./env";
import { entailmentPrompt, factExaminerPrompt } from "./prompts";

export interface GroundedContext {
  subject: string;
  level: string;
}

export interface GroundedBatch {
  /** Confirmed by the card: safe to show students, stamped `grounded`. */
  kept: GroundedDraft[];
  /** Not confirmed: a teacher decides. Students never see these. */
  review: ReviewItem[];
  /** Dropped for being malformed or citing something that is not on the card. */
  rejected: number;
}

const normalizedPrompt = (p: string): string => p.toLowerCase().replace(/\s+/g, " ").trim();

function draftFrom(q: FactExaminerOutput["result"]["questions"][number]): QuestionDraft {
  return {
    kind: "multiple_choice",
    prompt: q.prompt.trim(),
    options: q.options.map((o) => ({ id: o.id.trim().toLowerCase(), text: o.text.trim() })),
    answer: q.answer.trim().toLowerCase(),
    rubric: null,
    hints: q.hints.map((h) => h.trim()).filter((h) => h !== "").slice(0, 3),
    difficulty: q.difficulty,
    is_transfer: false,
    wrong_answer_misconceptions: [],
    run_code: "",
  };
}

/** A stand-in Question so the shared hint-leak check applies to a draft exactly as to a stored question. */
function asQuestion(d: QuestionDraft): Question {
  return {
    id: "draft",
    concept_ids: ["draft"],
    variant_group: "draft",
    difficulty: d.difficulty,
    answer_type: d.kind,
    prompt: d.prompt,
    options: d.options,
    expected_answer: d.answer,
    is_transfer: false,
    source: "generated",
  };
}

/**
 * Multiple-choice questions for descriptive subjects, each tied to a fact card. A draft is kept only when (1) the card it
 * cites exists, (2) the span it quotes really is on that card, and (3) a different-family judge that sees only the card
 * and the claimed answer says the card entails it, quoting words that really are on the card. Everything else is
 * returned for teacher review instead of being shown to students.
 */
export async function groundedQuestions(
  env: Env,
  scope: Scope,
  ctx: GroundedContext,
  cards: readonly FactCard[],
  avoid: readonly string[] = [],
): Promise<GroundedBatch> {
  const batch: GroundedBatch = { kept: [], review: [], rejected: 0 };
  if (cards.length === 0) return batch;
  const byId = new Map(cards.map((c) => [c.id, c]));

  const written = await runAgent(env, scope, {
    tier: "standard",
    role: ROLES.factExaminer,
    ...factExaminerPrompt({ ...ctx, cards: cards.map((c) => ({ id: c.id, text: c.text })), avoid: [...avoid] }),
    schema: FactExaminerSchema,
    inputReference: `fact-cards:${cards[0]?.syllabus_code ?? ""}`,
  });
  if (written === null) return batch;

  const seen = new Set(avoid.map(normalizedPrompt));
  const candidates: GroundedDraft[] = [];
  for (const q of written.result.questions) {
    const card = byId.get(q.card_id.trim());
    const draft = draftFrom(q);
    const prompt = normalizedPrompt(draft.prompt);
    if (card === undefined || !appearsIn(card, q.span) || draftProblems(draft, "other").length > 0 || seen.has(prompt)) {
      batch.rejected++;
      continue;
    }
    seen.add(prompt);
    candidates.push({ draft, card_id: card.id, span: q.span.trim() });
  }
  if (candidates.length === 0) return batch;

  const judged = await runAgent(env, scope, {
    tier: "verifier",
    role: ROLES.entailment,
    ...entailmentPrompt(
      candidates.map((c, i) => ({
        number: i + 1,
        card: byId.get(c.card_id)?.text ?? "",
        prompt: c.draft.prompt,
        options: c.draft.options,
        claim: claimedAnswer(c.draft),
      })),
    ),
    schema: EntailmentSchema,
    inputReference: `fact-cards:${cards[0]?.syllabus_code ?? ""}`,
  });
  const verdicts = new Map((judged?.result.judgments ?? []).map((j) => [j.number, j]));

  candidates.forEach((c, i) => {
    const card = byId.get(c.card_id);
    const verdict = verdicts.get(i + 1);
    if (card === undefined || verdict === undefined) {
      batch.review.push({ ...c, reason: "no_judgment" });
    } else if (verdict.verdict !== "entailed") {
      batch.review.push({ ...c, reason: verdict.verdict });
    } else if (!appearsIn(card, verdict.quote)) {
      // A judge that cannot point at the card's own words has not shown the card says it.
      batch.review.push({ ...c, reason: "quote_not_in_card" });
    } else {
      const q = asQuestion(c.draft);
      const hints = c.draft.hints.filter((h) => !leaksAnswer(q, h));
      batch.kept.push({ ...c, draft: { ...c.draft, hints, verification_tier: "grounded" } });
    }
  });
  return batch;
}

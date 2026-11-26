import { MASTERY_STATES, type SessionState } from "@tutorio/core";
import { z } from "zod";
import { WorkedExampleSchema } from "./agents";

const MasteryStateSchema = z.enum(MASTERY_STATES);

/**
 * Step content persisted next to the core session state (inside session_data) so a reload or a second
 * tab renders the same step without another LLM call.
 */
export const ExtSchema = z.object({
  v: z.literal(1),
  diagnostic: z
    .object({
      items: z.array(z.object({ questionId: z.string(), conceptId: z.string() })),
      index: z.number().int().min(0),
    })
    .nullable(),
  /** Concepts shown to the student in this session; feeds the INTRODUCED rule. */
  taught: z.array(z.string()),
  /** `pending`: the explanation is generated (and streamed) after the step is shown; `text` is empty until then. */
  teaching: z
    .object({ conceptId: z.string(), text: z.string(), fallback: z.boolean(), pending: z.boolean().optional(), worked: WorkedExampleSchema.nullable().optional() })
    .nullable(),
  question: z
    .object({
      id: z.string(),
      purpose: z.enum(["practice", "retry", "transfer"]),
      hints: z.array(z.object({ level: z.number().int(), text: z.string(), fallback: z.boolean() })),
      ungradedNotice: z.string().nullable(),
    })
    .nullable(),
  feedback: z
    .object({
      questionId: z.string(),
      attemptId: z.string(),
      outcome: z.enum(["correct", "partially_correct", "incorrect"]),
      response: z.string(),
      errorType: z.string().nullable(),
      whatWasRight: z.string().nullable(),
      whatWasWrong: z.string().nullable(),
      why: z.string().nullable(),
      nextCorrection: z.string().nullable(),
      misconceptionId: z.string().nullable(),
    })
    .nullable(),
  reteach: z
    .object({
      text: z.string(),
      fallback: z.boolean(),
      /** What the deferred reteach needs: the missed question, the student's answer and the diagnosis. */
      pending: z
        .object({ questionId: z.string(), response: z.string(), errorType: z.string(), explanation: z.string() })
        .optional(),
    })
    .nullable(),
  prerequisite: z.object({ conceptId: z.string(), reason: z.string(), moduleId: z.string().optional() }).nullable(),
  summary: z
    .object({
      conceptId: z.string(),
      state: MasteryStateSchema,
      event: z
        .object({
          rule: z.string(),
          fromState: MasteryStateSchema,
          toState: MasteryStateSchema,
          evidenceAttemptIds: z.array(z.string()),
        })
        .nullable(),
      nextAction: z.object({
        action: z.enum(["teach", "practice", "prerequisite_check", "advance", "review", "complete"]),
        conceptId: z.string(),
        reason: z.string(),
      }),
      bankExhausted: z.boolean(),
    })
    .nullable(),
  /**
   * Review sessions (G-013): the concepts planned when the session started, the position in them, and what each
   * answer did. Session-wide, so it survives every step and the final results screen.
   */
  review: z
    .object({
      queue: z.array(z.string()),
      index: z.number().int().min(0),
      results: z.array(
        z.object({
          conceptId: z.string(),
          attemptId: z.string(),
          outcome: z.enum(["correct", "partially_correct", "incorrect", "insufficient_evidence"]),
          maxHintLevel: z.number().int(),
          stateBefore: MasteryStateSchema,
          stateAfter: MasteryStateSchema,
          nextReviewAt: z.string().nullable(),
        }),
      ),
    })
    .nullable()
    .default(null),
  budgetExceeded: z.boolean(),
  /**
   * ISO time until which one request, in any process, holds the right to generate the pending explanation.
   * Others wait for its result instead of paying for a second model call; an expired claim can be taken over.
   */
  explaining: z.string().optional(),
});
export type Ext = z.infer<typeof ExtSchema>;

export const emptyExt = (): Ext => ({
  v: 1,
  diagnostic: null,
  taught: [],
  teaching: null,
  question: null,
  feedback: null,
  reteach: null,
  prerequisite: null,
  summary: null,
  review: null,
  budgetExceeded: false,
});

/** The external destination currently offered by a learning session. */
export function activeExternalPrerequisite(state: SessionState, ext: Ext): { conceptId: string; moduleId: string } | null {
  const choice = ext.prerequisite;
  if (state.mode === "review" || (state.status !== "TEACHING" && state.status !== "PREREQUISITE_CHECK") || choice?.moduleId === undefined) return null;
  return { conceptId: choice.conceptId, moduleId: choice.moduleId };
}

/** Drops step content that belongs to the phase being left; keeps session-wide fields. */
export const cleared = (ext: Ext): Ext => ({
  ...withoutClaim(ext),
  diagnostic: null,
  teaching: null,
  question: null,
  feedback: null,
  reteach: null,
  prerequisite: null,
  summary: null,
});

/** The same step content without an explanation claim. */
export function withoutClaim(ext: Ext): Ext {
  const { explaining: _claim, ...rest } = ext;
  return rest;
}

export type StateWithExt = SessionState & { ext: Ext };

export const withExt = (state: SessionState, ext: Ext): StateWithExt => ({ ...state, ext });

export function readExt(state: SessionState): Ext {
  const raw = (state as SessionState & { ext?: unknown }).ext;
  const parsed = ExtSchema.safeParse(raw);
  return parsed.success ? parsed.data : emptyExt();
}

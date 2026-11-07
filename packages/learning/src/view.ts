import type { Concept, Curriculum, Question } from "@tutorio/core";
import { getAttemptsByIds, getMasteryRecord, listMasteryRecords, type StoredSession } from "@tutorio/db";
import { conceptOf } from "./content";
import type { Env } from "./env";
import { looksLikeMaths } from "./maths-checker";
import type { Ext } from "./ext";
import type {
  AllowedAction,
  AttemptEvidence,
  FeedbackNextStep,
  Progress,
  QuestionView,
  SessionView,
} from "./types";

export interface ViewInput {
  stored: StoredSession;
  ext: Ext;
  curriculum: Curriculum;
}

/** Exact-value maths questions take optional working (T-010); other answers have no steps to check. */
export function acceptsWorking(q: Question): boolean {
  return q.answer_type === "exact_value" && q.expected_answer !== undefined && q.grading?.formula !== true && looksLikeMaths(q.expected_answer, true);
}

export function toQuestionView(q: Question, hints: { level: number; text: string }[]): QuestionView {
  return {
    id: q.id,
    prompt: q.prompt,
    answerType: q.answer_type,
    options: q.options === undefined ? null : q.options.map((o) => ({ id: o.id, text: o.text })),
    hintLevelUsed: hints.reduce((m, h) => Math.max(m, h.level), 0),
    hints: hints.map((h) => ({ level: h.level, text: h.text })),
    maxHintLevel: 5,
    acceptsWorking: acceptsWorking(q),
  };
}

function nextStepAfterFeedback(input: ViewInput): FeedbackNextStep {
  const fb = input.stored.state.feedback;
  if (fb === null) return "mastery_summary";
  if (fb.from === "transfer") return "mastery_summary";
  if (fb.outcome === "correct") return "transfer";
  if (fb.outcome === "incorrect" && input.stored.state.consecutive_incorrect >= 2) return "prerequisite_check";
  return "reteach";
}

async function evidence(env: Env, userId: string, ids: string[]): Promise<AttemptEvidence[]> {
  const rows = await getAttemptsByIds(env.db, userId, ids);
  // Preserve the order the rule cited them in.
  return ids.flatMap((id) => {
    const r = rows.find((x) => x.id === id);
    return r === undefined
      ? []
      : [
          {
            attemptId: r.id,
            questionId: r.questionId,
            outcome: r.outcome,
            maxHintLevel: r.maxHintLevel,
            variantGroup: r.variantGroup,
            isTransfer: r.isTransfer,
            createdAt: r.createdAt.toISOString(),
          },
        ];
  });
}

/** Pure read: every piece of step content comes from the persisted session, so no LLM is ever called here. */
export async function buildView(env: Env, input: ViewInput): Promise<SessionView> {
  const { stored, ext, curriculum } = input;
  const state = stored.state;
  const concept: Concept = conceptOf(curriculum, state.concept_id) ?? {
    id: state.concept_id,
    curriculum_id: curriculum.id,
    name: state.concept_id,
    description: "",
    prerequisite_concept_ids: [],
    difficulty: 1,
  };
  const record = await getMasteryRecord(env.db, stored.userId, concept.id);
  const masteryState = record?.state ?? "UNKNOWN";
  const diag = ext.diagnostic;
  const progress: Progress = {
    diagnostic: state.status === "DIAGNOSTIC" && diag !== null ? { current: Math.min(diag.index + 1, diag.items.length), total: diag.items.length } : null,
    masteryState,
    concept: {
      position: Math.max(0, curriculum.concepts.findIndex((c) => c.id === concept.id)) + 1,
      total: curriculum.concepts.length,
    },
  };
  const base = (actions: AllowedAction[]) => ({
    sessionId: stored.id,
    courseId: stored.courseId,
    conceptId: concept.id,
    conceptName: concept.name,
    progress,
    allowedActions: actions,
    budgetExceeded: ext.budgetExceeded,
  });
  const questionById = (id: string): Question | null => curriculum.questions.find((q) => q.id === id) ?? null;

  switch (state.status) {
    case "DIAGNOSTIC": {
      const item = diag?.items[diag.index];
      const q = item === undefined ? null : questionById(item.questionId);
      if (q !== null) return { kind: "diagnostic_question", ...base(["submit_answer", "pause"]), question: toQuestionView(q, []) };
      break;
    }
    case "TEACHING":
      return {
        kind: "teaching",
        ...base(ext.teaching?.pending === true ? ["pause"] : ["continue", "pause"]),
        explanation: ext.teaching?.text ?? concept.description,
        fallback: ext.teaching?.fallback ?? true,
        pending: ext.teaching?.pending === true,
      };
    case "PRACTICE":
    case "TRANSFER": {
      const eq = ext.question;
      const q = eq === null ? null : questionById(eq.id);
      if (eq !== null && q !== null) {
        const qv = toQuestionView(q, eq.hints);
        const actions: AllowedAction[] = ["submit_answer"];
        if (qv.hintLevelUsed < 5) actions.push("request_hint");
        if (eq.ungradedNotice !== null) actions.push("continue");
        actions.push("pause");
        return { kind: "practice_question", ...base(actions), phase: eq.purpose, question: qv, ungradedNotice: eq.ungradedNotice };
      }
      break;
    }
    case "FEEDBACK": {
      const fb = ext.feedback;
      const q = fb === null ? null : questionById(fb.questionId);
      if (fb !== null && q !== null) {
        const mis = fb.misconceptionId === null ? undefined : curriculum.misconceptions.find((m) => m.id === fb.misconceptionId);
        return {
          kind: "feedback",
          ...base(["continue", "pause"]),
          question: { id: q.id, prompt: q.prompt },
          outcome: fb.outcome,
          whatWasRight: fb.whatWasRight,
          whatWasWrong: fb.whatWasWrong,
          why: fb.why,
          nextCorrection: fb.nextCorrection,
          misconception: mis === undefined ? null : { id: mis.id, description: mis.description },
          nextStep: nextStepAfterFeedback(input),
        };
      }
      break;
    }
    case "RETEACH":
      return {
        kind: "reteach",
        ...base(ext.reteach?.pending === undefined ? ["continue", "pause"] : ["pause"]),
        explanation: ext.reteach?.text ?? concept.description,
        fallback: ext.reteach?.fallback ?? true,
        pending: ext.reteach?.pending !== undefined,
      };
    case "PREREQUISITE_CHECK": {
      const pre = ext.prerequisite;
      const target = conceptOf(curriculum, pre?.conceptId ?? concept.id) ?? concept;
      const rec = await getMasteryRecord(env.db, stored.userId, target.id);
      return {
        kind: "prerequisite_check",
        ...base(["continue", "pause"]),
        prerequisite: { conceptId: target.id, name: target.name, masteryState: rec?.state ?? "UNKNOWN" },
        reason: pre?.reason ?? "",
      };
    }
    case "MASTERY_UPDATE":
    case "NEXT_ACTION": {
      const s = ext.summary;
      if (s !== null) {
        const next = conceptOf(curriculum, s.nextAction.conceptId);
        return {
          kind: "mastery_summary",
          ...base(["continue", "pause"]),
          masteryState: s.state,
          event:
            s.event === null
              ? null
              : {
                  rule: s.event.rule,
                  fromState: s.event.fromState,
                  toState: s.event.toState,
                  evidence: await evidence(env, stored.userId, s.event.evidenceAttemptIds),
                },
          nextAction: {
            action: s.nextAction.action,
            conceptId: s.nextAction.conceptId,
            conceptName: next?.name ?? s.nextAction.conceptId,
            reason: s.nextAction.reason,
          },
          bankExhausted: s.bankExhausted,
        };
      }
      break;
    }
    case "PAUSED":
      return { kind: "paused", ...base(["resume"]) };
    case "COMPLETED": {
      const records = await listMasteryRecords(env.db, stored.userId);
      return {
        kind: "completed",
        ...base([]),
        mastery: curriculum.concepts.map((c) => ({
          conceptId: c.id,
          name: c.name,
          state: records.find((r) => r.conceptId === c.id)?.state ?? "UNKNOWN",
        })),
      };
    }
    case "CREATED":
      break;
  }
  // Persisted content missing (should not happen): degrade to a safe teaching view rather than throwing.
  return { kind: "teaching", ...base(["pause"]), explanation: concept.description, fallback: true, pending: false };
}

import {
  calibrate,
  estimateLearner,
  describeReviewResult,
  evidenceSentence,
  explainNextAction,
  isWeakPrerequisite,
  remainingGaps,
  REVIEW_HINT_CAP,
  summarizeEvidence,
  type Concept,
  type Curriculum,
  type MasteryState,
  type Question,
} from "@tutorio/core";
import {
  getAttemptsByIds,
  getMasteryRecord,
  listExternalPrerequisites,
  listMasteryAttempts,
  listMasteryRecords,
  listStudentMisconceptions,
  type StoredSession,
} from "@tutorio/db";
import { buildSessionContext } from "./context";
import { conceptOf } from "./content";
import { masteryMap } from "./progress";
import type { Env } from "./env";
import { looksLikeMaths } from "./maths-checker";
import { activeExternalPrerequisite, type Ext } from "./ext";
import type { ContextInput } from "./context";
import type { WorkedExample } from "./agents";
import type {
  AllowedAction,
  AttemptEvidence,
  FeedbackNextStep,
  WorkedExampleView,
  Progress,
  QuestionView,
  ReviewSummaryView,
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

export function toQuestionView(q: Question, hints: { level: number; text: string }[], maxHintLevel = 5): QuestionView {
  return {
    id: q.id,
    prompt: q.prompt,
    answerType: q.answer_type,
    options: q.options === undefined ? null : q.options.map((o) => ({ id: o.id, text: o.text })),
    hintLevelUsed: hints.reduce((m, h) => Math.max(m, h.level), 0),
    hints: hints.map((h) => ({ level: h.level, text: h.text })),
    maxHintLevel,
    acceptsWorking: acceptsWorking(q),
    ...(q.answer_type === "code" && { codeLanguage: q.language ?? "python" }),
  };
}

function nextStepAfterFeedback(input: ViewInput): FeedbackNextStep {
  const fb = input.stored.state.feedback;
  if (input.stored.state.mode === "review") {
    const r = input.ext.review;
    return r !== null && r.index + 1 < r.queue.length ? "review_next" : "review_summary";
  }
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

/** What reaching the next level would open: the concepts that list this one as a prerequisite. */
function unlocksFor(curriculum: Curriculum, conceptId: string, state: MasteryState): string | null {
  const dependents = curriculum.concepts.filter((c) => c.prerequisite_concept_ids.includes(conceptId)).map((c) => c.name);
  if (dependents.length === 0 || state === "MASTERED") return null;
  const names = dependents.length > 2 ? `${dependents.slice(0, 2).join(", ")} and more` : dependents.join(" and ");
  return state === "PROFICIENT" ? `${names} builds on this and is ready to start.` : `Reaching proficient here opens up ${names}.`;
}

/** Pure read: every piece of step content comes from the persisted session, so no LLM is ever called here. */
export async function buildView(env: Env, input: ViewInput): Promise<SessionView> {
  const { stored, ext, curriculum } = input;
  const state = stored.state;
  const review = state.mode === "review";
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
  const reviewPlan = ext.review;
  const progress: Progress = {
    diagnostic: state.status === "DIAGNOSTIC" && diag !== null ? { current: Math.min(diag.index + 1, diag.items.length), total: diag.items.length } : null,
    review: review && reviewPlan !== null ? { current: Math.min(reviewPlan.index + 1, reviewPlan.queue.length), total: reviewPlan.queue.length } : null,
    masteryState,
    concept: {
      position: Math.max(0, curriculum.concepts.findIndex((c) => c.id === concept.id)) + 1,
      total: curriculum.concepts.length,
    },
  };
  const base = (actions: AllowedAction[], more: Partial<ContextInput> = {}) => ({
    sessionId: stored.id,
    courseId: stored.courseId,
    conceptId: concept.id,
    conceptName: concept.name,
    context: buildSessionContext({
      status: state.status,
      mode: review ? "review" : "learning",
      courseTitle: curriculum.title,
      conceptName: concept.name,
      masteryState,
      purpose: null,
      feedbackNext: null,
      prerequisiteName: null,
      nextStepName: null,
      review: progress.review,
      ...more,
    }),
    progress,
    allowedActions: actions,
    budgetExceeded: ext.budgetExceeded,
  });
  const questionById = (id: string): Question | null => curriculum.questions.find((q) => q.id === id) ?? null;

  const external = activeExternalPrerequisite(state, ext);
  if (external !== null) {
    const links = await listExternalPrerequisites(env.db, stored.userId, stored.courseId, state.concept_id);
    const link = links.find((candidate) => candidate.moduleId === external.moduleId && candidate.conceptId === external.conceptId);
    const destination = link !== undefined && isWeakPrerequisite((await getMasteryRecord(env.db, stored.userId, link.conceptId))?.state) ? link : null;
    const frame = base(["continue", "pause"]);
    return {
      ...frame,
      kind: "external_prerequisite",
      destination,
      context: {
        ...frame.context,
        stage: "Course prerequisite",
        why: destination === null ? "Your place in this course is saved." : `${concept.name} builds on ${destination.conceptName}.`,
        next: "Choose where to study next.",
      },
    };
  }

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
        worked: workedView(ext.teaching?.worked),
      };
    case "PRACTICE":
    case "TRANSFER": {
      const eq = ext.question;
      const q = eq === null ? null : questionById(eq.id);
      if (eq !== null && q !== null) {
        const cap = review ? REVIEW_HINT_CAP : 5;
        const qv = toQuestionView(q, eq.hints, cap);
        const actions: AllowedAction[] = ["submit_answer"];
        if (qv.hintLevelUsed < cap) actions.push("request_hint");
        if (eq.ungradedNotice !== null) actions.push("continue");
        actions.push("pause");
        return {
          kind: "practice_question",
          ...base(actions, { purpose: eq.purpose }),
          phase: review ? "review" : eq.purpose,
          question: qv,
          ungradedNotice: eq.ungradedNotice,
        };
      }
      break;
    }
    case "FEEDBACK": {
      const fb = ext.feedback;
      const q = fb === null ? null : questionById(fb.questionId);
      if (fb !== null && q !== null) {
        const mis = fb.misconceptionId === null ? undefined : curriculum.misconceptions.find((m) => m.id === fb.misconceptionId);
        const nextStep = nextStepAfterFeedback(input);
        const [attempt] = await getAttemptsByIds(env.db, stored.userId, [fb.attemptId]);
        const choice = q.options?.find((o) => o.id === fb.response);
        const history = await listMasteryAttempts(env.db, stored.userId, concept.id);
        const nowIso = env.now().toISOString();
        const strengthChange = {
          before: estimateLearner(history.filter((a) => a.id !== fb.attemptId), nowIso).shownStrength,
          after: estimateLearner(history, nowIso).shownStrength,
        };
        return {
          kind: "feedback",
          ...base(["continue", "pause"], { feedbackNext: nextStep }),
          question: { id: q.id, prompt: q.prompt },
          yourAnswer: q.answer_type === "multiple_choice" ? (choice?.text ?? null) : fb.response,
          hintLevelUsed: attempt?.maxHintLevel ?? 0,
          outcome: fb.outcome,
          whatWasRight: fb.whatWasRight,
          whatWasWrong: fb.whatWasWrong,
          why: fb.why,
          nextCorrection: fb.nextCorrection,
          misconception: mis === undefined ? null : { id: mis.id, description: mis.description },
          nextStep,
          strengthChange,
          gradedByAi: attempt?.gradedBy === "llm",
          working: attempt?.working?.steps ?? null,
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
        ...base(["continue", "pause"], { prerequisiteName: target.name }),
        prerequisite: { conceptId: target.id, name: target.name, masteryState: rec?.state ?? "UNKNOWN" },
        reason: pre?.reason ?? "",
      };
    }
    case "MASTERY_UPDATE":
    case "NEXT_ACTION":
    case "COMPLETED": {
      if (review) return reviewSummaryView(env, input, base);
      const s = ext.summary;
      if (state.status === "COMPLETED") break;
      if (s !== null) {
        const next = conceptOf(curriculum, s.nextAction.conceptId);
        const shown = conceptOf(curriculum, s.conceptId) ?? concept;
        const attempts = await listMasteryAttempts(env.db, stored.userId, shown.id);
        const shownRecord = shown.id === concept.id ? record : await getMasteryRecord(env.db, stored.userId, shown.id);
        const summary = summarizeEvidence(attempts);
        const active = (await listStudentMisconceptions(env.db, stored.userId)).filter((m) => m.status === "active" && m.conceptId === shown.id);
        return {
          kind: "mastery_summary",
          ...base(["continue", "pause"], { nextStepName: next?.name ?? null }),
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
            reason: explainNextAction(curriculum, { action: s.nextAction.action, concept_id: s.nextAction.conceptId, reason: s.nextAction.reason }, await masteryMap(env.db, stored.userId)),
          },
          bankExhausted: s.bankExhausted,
          evidenceSummary: summary,
          evidenceSentence: evidenceSentence(summary),
          remaining: remainingGaps({ state: s.state, attempts, nextReviewAt: shownRecord?.nextReviewAt?.toISOString() ?? null }),
          unlocks: unlocksFor(curriculum, shown.id, s.state),
          activeMisconceptions: active.map((m) => ({ id: m.misconceptionTypeId, description: m.description })),
          strength: estimateLearner(attempts, env.now().toISOString()).shownStrength,
          calibrationAdvice: calibrate(attempts).advice,
        };
      }
      break;
    }
    case "PAUSED":
      return { kind: "paused", ...base(["resume"]) };
    case "CREATED":
      break;
  }
  if (state.status === "COMPLETED") {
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
  // Persisted content missing (should not happen): degrade to a safe teaching view rather than throwing.
  return { kind: "teaching", ...base(["pause"]), explanation: concept.description, fallback: true, pending: false, worked: null };
}

function workedView(w: WorkedExample | null | undefined): WorkedExampleView | null {
  if (w == null) return null;
  return {
    example: { problem: w.worked_example.problem, steps: w.worked_example.steps },
    completion: { problem: w.completion.problem, shownSteps: w.completion.shown_steps, finalStep: w.completion.final_step },
  };
}

/** The results of a review session: one line per reviewed concept, with what the mastery rules did with it. */
function reviewSummaryView(
  env: Env,
  input: ViewInput,
  base: (actions: AllowedAction[], more?: Partial<ContextInput>) => Omit<ReviewSummaryView, "kind" | "results" | "finished">,
): ReviewSummaryView {
  const { stored, ext, curriculum } = input;
  const finished = stored.state.status === "COMPLETED";
  const now = env.now().toISOString();
  const results = (ext.review?.results ?? []).map((r) => {
    const name = conceptOf(curriculum, r.conceptId)?.name ?? r.conceptId;
    return {
      conceptId: r.conceptId,
      name,
      outcome: r.outcome,
      stateBefore: r.stateBefore,
      stateAfter: r.stateAfter,
      result: describeReviewResult({
        before: r.stateBefore,
        after: r.stateAfter,
        outcome: r.outcome,
        maxHintLevel: r.maxHintLevel,
        nextReviewAt: r.nextReviewAt,
        now,
      }),
    };
  });
  return { kind: "review_summary", ...base(finished ? [] : ["continue", "pause"]), results, finished };
}

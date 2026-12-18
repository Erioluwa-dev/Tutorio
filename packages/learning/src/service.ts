import {
  calibrate,
  computeDailyGoal,
  computeMilestones,
  computeStreak,
  forecastFade,
  createSession as newSessionState,
  estimateLearner,
  targetDifficulty,
  firstInvalidStep,
  gradeAnswer,
  gradeWorking,
  keyCountsForMastery,
  AI_NOTICE_VARIANTS,
  invalidStepNote,
  planReview,
  explainNextAction,
  REVIEW_HINT_CAP,
  selectDiagnostic,
  TopicRequestSchema,
  transition,
  type Curriculum,
  type MasteryAttempt,
  type NextAction,
  type NextActionKind,
  type Question,
  type SessionEvent,
  type SessionState,
} from "@tutorio/core";
import {
  attachHintsToAttempt,
  createCourse,
  createSession as insertSession,
  getCourse,
  getExtractedGradingQuestion,
  getLegacyGradingKey,
  getMasteryRecord,
  getSession,
  getStudyNote as loadStudyNote,
  isExtractedQuestionSource,
  listCourses,
  listMasteryAttempts,
  listMasteryEvents,
  lockMasteryRecordsTx,
  recordChatMisconceptionSignal,
  listMasteryRecords,
  listRecommendations,
  listSessions,
  listStudentMisconceptions,
  listUserAttempts,
  listVisibleExtraQuestions,
  moduleOfCourse,
  getModuleLanguageChoice,
  listModuleLanguages,
  recordAttempt,
  recordErrorDiagnosis,
  recordHintEvent,
  resolveConceptMisconceptions,
  getThinkingLevel,
  saveSessionState,
  upsertStudentMisconception,
  type AttemptDetail,
  type Db,
  type StoredSession,
} from "@tutorio/db";
import {
  conceptOf,
  diagnose,
  wrongFormDiagnosis,
  DONT_KNOW_RESPONSE,
  dontKnowDiagnosis,
  generateHint,
  generateTutorReply,
  generateReteach,
  generateTeaching,
  gradeFreeText,
  UNGRADED_NOTICE,
  type Diagnosis,
  type FreeTextGrade,
} from "./content";
import type { ThinkingLevel } from "@tutorio/ai";
import { curriculumLoader, fail, ok, type Env, type ProseSink, type Scope } from "./env";
import { activeExternalPrerequisite, cleared, emptyExt, readExt, withExt, withoutClaim, type Ext } from "./ext";
import {
  applyFor,
  computeFor,
  findWeakExternalPrerequisite,
  masteryMap,
  pickQuestion,
  recommend,
  recommendAvoidingExhausted,
  recommendWithModuleLinks,
  studyPrioritiesForCourse,
  reviewableConcepts,
  routeFor,
  seenQuestions,
  pickReviewQuestion,
  storeRecommendation,
  type MasteryMap,
  listExcludedIds,
} from "./progress";
import type {
  AttemptOutcome,
  ContinueOptions,
  Dashboard,
  DashboardCourse,
  HintResult,
  TutorReplyResult,
  LearningError,
  LearningService,
  LearningServiceOptions,
  Result,
  SessionView,
  StudyNoteView,
} from "./types";
import { acceptsWorking, buildView } from "./view";
import { courseForTopic, DEFAULT_GENERATION_LIMITS, topUpConcept, type GenerationLimits } from "./generation";
import { buildNote, currentHash, refreshNoteEvidence } from "./notes/service";
import { noteMarkdown } from "./notes/markdown";
import { conceptMasteryView, courseDetailView, sessionSummaryView } from "./insight";
import { fileContentReport, fileQuestionReport } from "./reports";

const DEFAULT_MAX_LLM_CALLS = 60;
const MAX_RESPONSE_CHARS = 4000;
const STORED_RESPONSE_CHARS = 500;
const MAX_HINT_LEVEL = 5;
const RECENT_ACTIVITY = 10;

class ConflictSignal extends Error {
  constructor(readonly reason: "stale" | "not_found" | "key_changed") {
    super(reason);
  }
}

interface Ctx {
  userId: string;
  stored: StoredSession;
  ext: Ext;
  curriculum: Curriculum;
  /** Retired template ids, fetched once per session load; their questions are never served. */
  retiredTemplateIds: ReadonlySet<string>;
  selectionLanguage: "python" | "c" | undefined;
  /** The student's thinking level (A-004), read from the database when the session loads, never from a request. */
  thinkingLevel: ThinkingLevel;
}

/** The state/ext to persist, plus the concepts whose "taught" flag must be applied in the same transaction. */
interface Step {
  state: SessionState;
  ext: Ext;
  taught?: string;
}

function prerequisiteOfferRecommendation(s: Step): NextAction | null {
  if (activeExternalPrerequisite(s.state, s.ext) === null) return null;
  // Today resumes the local session where the student can choose either direction.
  return { action: "prerequisite_check", concept_id: s.state.concept_id, reason: "Choose how to continue with your course prerequisite." };
}

function step(state: SessionState, event: SessionEvent): SessionState {
  const r = transition(state, event);
  // Callers only send events the current status allows; failing loudly beats persisting a bad state.
  if (!r.ok) throw new Error(r.error);
  return r.state;
}

const maxHint = (ext: Ext): number => ext.question?.hints.reduce((m, h) => Math.max(m, h.level), 0) ?? 0;

/** Counted as incorrect, so the mastery rules see an honest gap, but never graded or analysed by an LLM. */
const DONT_KNOW_GRADE: FreeTextGrade & { gradedBy: "deterministic" } = {
  outcome: "incorrect",
  reasoningQuality: null,
  right: null,
  wrong: "You said you don't know this yet.",
  misconceptionId: null,
  gradedBy: "deterministic",
};

const WITHHELD_KEY_GRADE: typeof DONT_KNOW_GRADE = {
  outcome: "insufficient_evidence",
  reasoningQuality: null,
  right: null,
  wrong: null,
  misconceptionId: null,
  gradedBy: "deterministic",
};

/** How long one request may hold the right to generate an explanation before another may take over. */
const EXPLAIN_CLAIM_MS = 60_000;
const EXPLAIN_POLL_MS = 250;
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** The fade forecast, placed in the course that teaches each concept. A concept due for review already has its own prompt. */
function fadingSoon(attempts: readonly ReturnType<typeof toMasteryAttempt>[], courses: readonly DashboardCourse[], now: string): Dashboard["progress"]["fading"] {
  const byConcept = new Map<string, ReturnType<typeof toMasteryAttempt>[]>();
  for (const a of attempts) byConcept.set(a.concept_id, [...(byConcept.get(a.concept_id) ?? []), a]);
  return forecastFade(byConcept, now).flatMap((f) => {
    const course = courses.find((c) => c.mastery.some((m) => m.conceptId === f.conceptId));
    const concept = course?.mastery.find((m) => m.conceptId === f.conceptId);
    if (course === undefined || concept === undefined) return [];
    return [{ conceptId: f.conceptId, conceptName: concept.name, courseId: course.courseId, strengthNow: f.strengthNow, strengthThen: f.strengthThen, crossesAt: f.crossesAt }];
  });
}

/** An attempt row in the shape the core rules read, keeping its concept for grouping. */
function toMasteryAttempt(a: AttemptDetail): MasteryAttempt & { concept_id: string } {
  return {
    id: a.id,
    concept_id: a.conceptId,
    outcome: a.outcome,
    max_hint_level: a.maxHintLevel,
    variant_group: a.variantGroup,
    is_transfer: a.isTransfer,
    created_at: a.createdAt.toISOString(),
    verification_tier: a.verificationTier,
    self_reported_confidence: a.selfReportedConfidence,
    difficulty: a.difficulty,
  };
}

export function createLearningService(opts: LearningServiceOptions): LearningService {
  const { db } = opts;
  const courses = curriculumLoader(db, opts.now);
  const env: Env = {
    db,
    gateway: opts.gateway,
    now: opts.now,
    newId: opts.newId ?? (() => crypto.randomUUID()),
    maxLlmCalls: opts.limits?.maxLlmCallsPerSession ?? DEFAULT_MAX_LLM_CALLS,
    runs: opts.runs,
    defaultSlug: opts.curriculumSlug,
    curriculum: courses.load,
    forgetCurriculum: courses.forget,
    codeRunner: opts.codeRunner ?? null,
    mathChecker: opts.mathChecker ?? null,
    onGenerationStats: opts.onGenerationStats,
    onTelemetryError: opts.onTelemetryError,
  };

  async function loadCtx(userId: string, sessionId: string): Promise<Result<Ctx>> {
    const stored = await getSession(db, userId, sessionId);
    if (stored === null) return fail("not_found", "session not found");
    const course = await getCourse(db, userId, stored.courseId);
    if (course === null) return fail("not_found", "course not found");
    const shared = await env.curriculum(course.curriculumSlug);
    if (shared === null) return fail("curriculum_not_found", "curriculum not found");
    // This student's copy: the shared curriculum plus visible past-paper items whose key counts
    // (E-006, D-14). Merged per request, never into the shared cache, so other students' private items never appear.
    const curriculum = await withVisiblePastQuestions(userId, shared);
    const mod = await moduleOfCourse(db, userId, stored.courseId);
    const languages = mod === null ? [] : (await listModuleLanguages(db, mod.id)).filter((language): language is "python" | "c" => language === "python" || language === "c");
    const choice = mod === null ? null : await getModuleLanguageChoice(db, userId, mod.id);
    const selectionLanguage = languages.length > 1 && (choice === "python" || choice === "c") && languages.includes(choice) ? choice : undefined;
    return ok({ userId, stored, ext: readExt(stored.state), curriculum, retiredTemplateIds: new Set(await listExcludedIds(db)), selectionLanguage, thinkingLevel: await getThinkingLevel(db, userId) });
  }

  async function withVisiblePastQuestions(userId: string, shared: Curriculum): Promise<Curriculum> {
    const extras = await listVisibleExtraQuestions(db, userId, shared.id, { countingOnly: true, includeAssignments: false });
    if (extras.length === 0) return shared;
    const ids = new Set(shared.questions.map((q) => q.id));
    return { ...shared, questions: [...shared.questions, ...extras.filter((q) => !ids.has(q.id))] };
  }

  /** Runs `produce` and the version-checked state write in one transaction; a stale version rolls everything back. */
  async function commit<T>(
    ctx: Ctx,
    scope: Scope,
    produce: (tx: Db) => Promise<{ state: SessionState; ext: Ext; value: T }>,
  ): Promise<Result<T>> {
    try {
      const value = await db.transaction(async (tx) => {
        const out = await produce(tx);
        const ext = scope.budgetExceeded && !out.ext.budgetExceeded ? { ...out.ext, budgetExceeded: true } : out.ext;
        const saved = await saveSessionState(tx, ctx.userId, ctx.stored.id, ctx.stored.version, withExt(out.state, ext), env.now());
        if (!saved.ok) throw new ConflictSignal(saved.reason);
        return out.value;
      });
      return ok(value);
    } catch (e) {
      if (e instanceof ConflictSignal) {
        if (e.reason === "key_changed") return fail("conflict", "The answer key changed. Reload and try again.");
        return e.reason === "stale"
          ? fail("conflict", "this session changed in another tab or request; reload and try again")
          : fail("not_found", "session not found");
      }
      throw e;
    }
  }

  const scopeFor = (ctx: Ctx): Scope => ({ userId: ctx.userId, sessionId: ctx.stored.id, budgetExceeded: false, thinkingLevel: ctx.thinkingLevel });

  async function viewOf(userId: string, sessionId: string): Promise<Result<SessionView>> {
    const ctx = await loadCtx(userId, sessionId);
    if (!ctx.ok) return ctx;
    return ok(await buildView(env, ctx.value));
  }

  async function commitStep(ctx: Ctx, scope: Scope, s: Step): Promise<Result<SessionView>> {
    const committed = await commit(ctx, scope, async (tx) => {
      if (s.taught !== undefined) await applyFor(env, tx, ctx.userId, s.taught, true);
      const offer = prerequisiteOfferRecommendation(s);
      if (offer !== null && ctx.ext.prerequisite?.moduleId === undefined) {
        await storeRecommendation(tx, ctx.userId, ctx.stored.id, offer);
      } else if (s.ext.prerequisite?.moduleId === undefined && ctx.ext.prerequisite?.moduleId !== undefined) {
        await storeRecommendation(tx, ctx.userId, ctx.stored.id, recommend(ctx.curriculum, s.state.concept_id, await masteryMap(tx, ctx.userId)));
      }
      return { state: s.state, ext: s.ext, value: undefined };
    });
    if (!committed.ok) return committed;
    return viewOf(ctx.userId, ctx.stored.id);
  }

  // ---------- step builders (may call the LLM; never write) ----------

  async function teachingStep(ctx: Ctx, scope: Scope, state: SessionState, conceptId: string, defer = false): Promise<Step> {
    const concept = conceptOf(ctx.curriculum, conceptId);
    if (concept === null) throw new Error(`unknown concept ${conceptId}`);
    // Deferred: the explanation is generated and streamed once the screen is showing (`streamExplanation`).
    const t = defer ? { text: "", fallback: false, pending: true } : await generateTeaching(env, scope, ctx.curriculum, concept);
    const next: SessionState = { ...state, concept_id: conceptId };
    return {
      state: next,
      ext: {
        ...cleared(ctx.ext),
        teaching: { conceptId, text: t.text, fallback: t.fallback, ...("pending" in t && { pending: true }), ...("worked" in t && { worked: t.worked }) },
        taught: ctx.ext.taught.includes(conceptId) ? ctx.ext.taught : [...ctx.ext.taught, conceptId],
      },
      taught: conceptId,
    };
  }

  /** The bank ran out: park the session on a summary whose next action skips exhausted concepts. */
  async function exhaustedStep(ctx: Ctx, state: SessionState, conceptId: string): Promise<Step> {
    const mastery = await masteryMap(db, ctx.userId);
    const seen = await seenQuestions(db, ctx.userId);
    const due = await reviewableConcepts(db, ctx.userId, env.now(), ctx.curriculum, seen, ctx.retiredTemplateIds, ctx.selectionLanguage);
    const priorities = await studyPrioritiesForCourse(db, ctx.userId, ctx.stored.courseId, mastery);
    const rec = recommendAvoidingExhausted(ctx.curriculum, ctx.stored.targetConceptId, mastery, seen, due, ctx.retiredTemplateIds, priorities, ctx.selectionLanguage);
    const events = await listMasteryEvents(db, ctx.userId, conceptId);
    const last = events.at(-1);
    return {
      state: { ...state, status: "NEXT_ACTION", feedback: null },
      ext: {
        ...cleared(ctx.ext),
        summary: {
          conceptId,
          state: mastery[conceptId] ?? "UNKNOWN",
          event:
            last === undefined
              ? null
              : { rule: last.rule, fromState: last.fromState, toState: last.toState, evidenceAttemptIds: last.evidenceAttemptIds },
          nextAction: {
            action: rec.action,
            conceptId: rec.concept_id,
            // The policy's own reason would claim the exhausted concept is proficient, which is not what happened.
            reason:
              rec.action === "complete"
                ? "No unseen practice questions are left in this course."
                : `No unseen practice questions are left for ${conceptOf(ctx.curriculum, conceptId)?.name ?? conceptId}; moving on.`,
          },
          bankExhausted: true,
        },
      },
    };
  }

  /**
   * Picks a question; a generated concept with none left is topped up once first (G-008). The top-up adds to the
   * shared course, not to this session, so it stays valid even if this session's own write later conflicts.
   */
  async function pickOrTopUp(
    ctx: Ctx,
    scope: Scope,
    conceptId: string,
    purpose: "practice" | "retry" | "transfer",
    seen: { ids: string[]; groups: string[] },
  ): Promise<Question | null> {
    // Aim each question at the level this learner is likely, but not certain, to get right.
    const target = targetDifficulty(estimateLearner(await listMasteryAttempts(db, scope.userId, conceptId), env.now().toISOString()));
    const q = pickQuestion(ctx.curriculum, conceptId, purpose, seen, ctx.retiredTemplateIds, target, ctx.selectionLanguage);
    if (q !== null || ctx.curriculum.status !== "generated") return q;
    if ((await topUpConcept(env, scope, ctx.curriculum, conceptId, ctx.selectionLanguage)) === 0) return null;
    const fresh = await env.curriculum(ctx.curriculum.slug);
    if (fresh === null) return null;
    const learnerCurriculum = await withVisiblePastQuestions(scope.userId, fresh);
    return pickQuestion(learnerCurriculum, conceptId, purpose, seen, ctx.retiredTemplateIds, target, ctx.selectionLanguage);
  }

  /**
   * `state` must already be in PRACTICE or TRANSFER. `pending` is a question answered in the same request
   * whose attempt is not written yet; it must count as seen or it could be served again straight away.
   */
  async function questionStep(
    ctx: Ctx,
    scope: Scope,
    state: SessionState,
    purpose: "practice" | "retry" | "transfer",
    baseExt?: Ext,
    pending?: Question,
  ): Promise<Step> {
    const stored = await seenQuestions(db, ctx.userId);
    const seen =
      pending === undefined ? stored : { ids: [...stored.ids, pending.id], groups: [...stored.groups, pending.variant_group] };
    const q = await pickOrTopUp(ctx, scope, state.concept_id, purpose, seen);
    if (q === null) return exhaustedStep(ctx, state, state.concept_id);
    return {
      state,
      ext: { ...cleared(baseExt ?? ctx.ext), question: { id: q.id, purpose, hints: [], ungradedNotice: null } },
    };
  }

  /** After the last Feedback of a transfer (or when no transfer item exists): summarise and offer the next action. */
  async function summaryStep(ctx: Ctx, state: SessionState): Promise<Step> {
    const mastery = await masteryMap(db, ctx.userId);
    const conceptId = state.concept_id;
    const events = await listMasteryEvents(db, ctx.userId, conceptId);
    const last = events.at(-1);
    const due = await reviewableConcepts(db, ctx.userId, env.now(), ctx.curriculum, await seenQuestions(db, ctx.userId), ctx.retiredTemplateIds, ctx.selectionLanguage);
    const priorities = await studyPrioritiesForCourse(db, ctx.userId, ctx.stored.courseId, mastery);
    const rec = recommend(ctx.curriculum, ctx.stored.targetConceptId, mastery, due, priorities);
    return {
      state,
      ext: {
        ...cleared(ctx.ext),
        summary: {
          conceptId,
          state: mastery[conceptId] ?? "UNKNOWN",
          event:
            last === undefined
              ? null
              : { rule: last.rule, fromState: last.fromState, toState: last.toState, evidenceAttemptIds: last.evidenceAttemptIds },
          nextAction: { action: rec.action, conceptId: rec.concept_id, reason: rec.reason },
          bankExhausted: false,
        },
      },
    };
  }

  /** Previews the diagnostic's mastery (including the answer being submitted), then routes the session. */
  async function afterDiagnosticStep(
    ctx: Ctx,
    scope: Scope,
    preview: { conceptId: string; question: Question; attempt: MasteryAttempt } | null,
  ): Promise<Step> {
    const touched = [...new Set((ctx.ext.diagnostic?.items ?? []).map((i) => i.conceptId))];
    const mastery: MasteryMap = await masteryMap(db, ctx.userId);
    for (const id of touched) {
      const extra = preview !== null && preview.conceptId === id ? [preview.attempt] : [];
      // Capped like the stored result, so the route matches the state the diagnostic records.
      mastery[id] = (await computeFor(db, ctx.userId, id, false, extra, true)).result.state;
    }
    const target = ctx.stored.targetConceptId;
    const toTeaching = step(ctx.stored.state, { type: "diagnostic_complete" });
    const rec = await recommendWithModuleLinks(db, ctx.userId, ctx.stored.courseId, ctx.curriculum, target, mastery);
    return startConceptStep(ctx, scope, toTeaching, rec, mastery, { pending: preview?.question });
  }

  /** Saves the local concept position before offering an external prerequisite or starting its lesson. */
  async function startConceptStep(
    ctx: Ctx, scope: Scope, state: SessionState, rec: NextAction, mastery: MasteryMap,
    options: { defer?: boolean; pending?: Question | undefined },
  ): Promise<Step> {
    const route = routeFor(rec, mastery);
    const base = cleared(ctx.ext);
    if (route.kind === "external") {
      return { state, ext: { ...base, prerequisite: { conceptId: route.conceptId, moduleId: route.moduleId, reason: rec.reason } } };
    }
    const baseCtx = { ...ctx, ext: base };
    if (route.kind === "teach") return teachingStep(baseCtx, scope, state, route.conceptId, options.defer);
    // Practice (or "already done"): the student has shown enough, so skip the lesson.
    const conceptId = route.kind === "practice" ? route.conceptId : state.concept_id;
    const practicing = step({ ...state, concept_id: conceptId }, { type: "teaching_done" });
    return questionStep(baseCtx, scope, practicing, "practice", base, options.pending);
  }

  // ---------- commands ----------

  const generationLimits: GenerationLimits = { ...DEFAULT_GENERATION_LIMITS, ...opts.generation };

  async function startTopicCourse(
    userId: string,
    input: Parameters<LearningService["startTopicCourse"]>[1],
  ): Promise<Result<{ courseId: string; targetConceptId: string }>> {
    const request = TopicRequestSchema.safeParse({ topic: input.topic, goal: input.goal, level: input.level, ...(input.outline !== undefined && { outline: input.outline }) });
    if (!request.success) return fail("invalid_input", "topic, goal and level are required");
    const slug = await courseForTopic(env, userId, request.data, generationLimits, env.onGenerationStats, input.trace, input.reservationKey);
    if (!slug.ok) return slug;
    const curriculum = await env.curriculum(slug.value);
    const target = curriculum?.concepts.at(-1);
    if (curriculum === null || target === undefined) return fail("curriculum_not_found", "curriculum not found");
    const row = await createCourse(db, userId, {
      curriculumId: curriculum.id,
      selfReportedConfidence: input.selfReportedConfidence,
      level: request.data.level,
      ...(input.targetDate !== undefined && { targetDate: input.targetDate }),
    });
    return ok({ courseId: row.id, targetConceptId: target.id });
  }

  async function startCourse(userId: string, input: Parameters<LearningService["startCourse"]>[1]): Promise<Result<string>> {
    const slug = input.curriculumSlug ?? env.defaultSlug;
    if (slug === undefined) return fail("invalid_input", "curriculumSlug is required");
    const curriculum = await env.curriculum(slug);
    if (curriculum === null) return fail("curriculum_not_found", "curriculum not found");
    const row = await createCourse(db, userId, {
      curriculumId: curriculum.id,
      selfReportedConfidence: input.selfReportedConfidence,
      ...(input.level !== undefined && { level: input.level }),
      ...(input.targetDate !== undefined && { targetDate: input.targetDate }),
    });
    return ok(row.id);
  }

  function defaultTarget(curriculum: Curriculum, mastery: MasteryMap): string | null {
    const open = curriculum.concepts.find((c) => mastery[c.id] !== "PROFICIENT" && mastery[c.id] !== "MASTERED");
    if (open === undefined) return curriculum.concepts.at(-1)?.id ?? null;
    return recommend(curriculum, open.id, mastery).concept_id;
  }

  async function startSession(
    userId: string,
    input: { courseId: string; targetConceptId?: string },
  ): Promise<Result<string>> {
    const course = await getCourse(db, userId, input.courseId);
    if (course === null) return fail("not_found", "course not found");
    const moduleRow = await moduleOfCourse(db, userId, input.courseId);
    const offeredLanguages = moduleRow === null ? [] : (await listModuleLanguages(db, moduleRow.id)).filter((language): language is "python" | "c" => language === "python" || language === "c");
    const savedLanguage = moduleRow === null ? null : await getModuleLanguageChoice(db, userId, moduleRow.id);
    if (offeredLanguages.length > 1 && (savedLanguage !== "python" && savedLanguage !== "c" || !offeredLanguages.includes(savedLanguage))) {
      return fail("invalid_input", "Choose your programming language before starting this course.");
    }
    const selectionLanguage = offeredLanguages.length > 1 && (savedLanguage === "python" || savedLanguage === "c") ? savedLanguage : undefined;
    const curriculum = await env.curriculum(course.curriculumSlug);
    if (curriculum === null) return fail("curriculum_not_found", "curriculum not found");
    const mastery = await masteryMap(db, userId);
    const target = input.targetConceptId ?? defaultTarget(curriculum, mastery);
    if (target === null || conceptOf(curriculum, target) === null) return fail("invalid_target", "unknown target concept");

    const seen = await seenQuestions(db, userId);
    const order = [target, ...(conceptOf(curriculum, target)?.prerequisite_concept_ids ?? [])];
    const retired = await listExcludedIds(db);
    const learnerCurriculum = await withVisiblePastQuestions(userId, curriculum);
    const items = selectDiagnostic({ curriculum: learnerCurriculum, conceptId: target, seenQuestionIds: seen.ids, excludedTemplateIds: retired, language: selectionLanguage })
      .filter((q) => q.answer_type !== "free_text")
      .map((q) => ({ questionId: q.id, conceptId: order.find((id) => q.concept_ids.includes(id)) ?? target }));

    const state = step(newSessionState(target), { type: "start_diagnostic" });
    const ext: Ext = { ...emptyExt(), diagnostic: { items, index: 0 } };
    const stored = await insertSession(db, userId, { courseId: input.courseId, targetConceptId: target, state: withExt(state, ext) });
    if (stored === null) return fail("not_found", "course not found");

    if (items.length === 0) {
      const ctx = await loadCtx(userId, stored.id);
      if (!ctx.ok) return ctx;
      const scope = scopeFor(ctx.value);
      const next = await afterDiagnosticStep(ctx.value, scope, null);
      const committed = await commitStep(ctx.value, scope, next);
      if (!committed.ok) return committed;
    }
    return ok(stored.id);
  }

  /**
   * A review session (G-013): one fresh question for each due concept of the course, up to a handful. It reuses
   * the learning session and its mastery rules; only the selection and the hint cap differ. An open review of the
   * same course is resumed rather than duplicated.
   */
  async function startReview(userId: string, input: { courseId: string }): Promise<Result<string>> {
    const course = await getCourse(db, userId, input.courseId);
    if (course === null) return fail("not_found", "course not found");
    const moduleRow = await moduleOfCourse(db, userId, input.courseId);
    const offeredLanguages = moduleRow === null ? [] : (await listModuleLanguages(db, moduleRow.id)).filter((language): language is "python" | "c" => language === "python" || language === "c");
    const savedLanguage = moduleRow === null ? null : await getModuleLanguageChoice(db, userId, moduleRow.id);
    if (offeredLanguages.length > 1 && (savedLanguage !== "python" && savedLanguage !== "c" || !offeredLanguages.includes(savedLanguage))) {
      return fail("invalid_input", "Choose your programming language before starting this course.");
    }
    const language = offeredLanguages.length > 1 && (savedLanguage === "python" || savedLanguage === "c") ? savedLanguage : undefined;
    const curriculum = await env.curriculum(course.curriculumSlug);
    if (curriculum === null) return fail("curriculum_not_found", "curriculum not found");
    const open = (await listSessions(db, userId)).find(
      (s) => s.courseId === input.courseId && s.state.mode === "review" && s.state.status !== "COMPLETED",
    );
    if (open !== undefined) return ok(open.id);

    const seen = await seenQuestions(db, userId);
    const retired = new Set(await listExcludedIds(db));
    const due = await reviewableConcepts(db, userId, env.now(), curriculum, seen, retired, language);
    const reviewCurriculum = language === undefined ? curriculum : { ...curriculum, questions: curriculum.questions.filter((q) => q.language_tag === undefined || q.language_tag === "neutral" || q.language_tag === language) };
    const queue = planReview({ curriculum: reviewCurriculum, due, seenQuestionIds: seen.ids, seenVariantGroups: seen.groups, excludedTemplateIds: [...retired] });
    const first = queue[0];
    const question = first === undefined ? null : pickReviewQuestion(curriculum, first, seen, retired, language);
    if (first === undefined || question === null) return fail("review_unavailable", "nothing is due for review right now");

    const started = step(newSessionState(first, "review"), { type: "start_review" });
    const ext: Ext = {
      ...emptyExt(),
      taught: [first],
      question: { id: question.id, purpose: "practice", hints: [], ungradedNotice: null },
      review: { queue, index: 0, results: [] },
    };
    const stored = await insertSession(db, userId, { courseId: input.courseId, targetConceptId: first, state: withExt(started, ext) });
    if (stored === null) return fail("not_found", "course not found");
    return ok(stored.id);
  }

  async function getView(userId: string, sessionId: string): Promise<Result<SessionView>> {
    return viewOf(userId, sessionId);
  }

  async function grade(
    scope: Scope,
    q: Question,
    response: string,
  ): Promise<FreeTextGrade & { gradedBy: "deterministic" | "llm"; wrongForm?: true }> {
    // Exact answers (including maths and code) are decided by code and tools, never by an LLM.
    const det = await gradeAnswer(q, response, { mathChecker: env.mathChecker ?? null, codeExecutor: env.codeRunner });
    if (det.kind === "graded") {
      return {
        outcome: det.outcome,
        reasoningQuality: null,
        right: det.right ?? null,
        wrong: det.note ?? null,
        misconceptionId: null,
        gradedBy: "deterministic",
        ...(det.wrongForm === true && { wrongForm: true as const }),
      };
    }
    // Sessions have no exam mode yet (post-MVP); exam preparation will pass "exam" for stricter grading.
    return { ...(await gradeFreeText(env, scope, q, response, "learning")), gradedBy: "llm" };
  }

  /** What went wrong, with the first working step that does not follow named. A correct answer only gets the step note. */
  function wrongText(outcome: AttemptOutcome, wrong: string | null, stepNote: string | null): string | null {
    if (outcome === "correct") {
      return stepNote === null ? null : `Your answer is right, but check your working: ${stepNote.charAt(0).toLowerCase()}${stepNote.slice(1)}`;
    }
    return [wrong ?? "Your answer did not match what the question asks for.", stepNote].filter((x) => x !== null).join(" ");
  }

  async function submitAnswer(
    userId: string,
    sessionId: string,
    input: Parameters<LearningService["submitAnswer"]>[2],
  ): Promise<Result<SessionView>> {
    const loaded = await loadCtx(userId, sessionId);
    if (!loaded.ok) return loaded;
    const ctx = loaded.value;
    const state = ctx.stored.state;
    const status = state.status;
    if (status !== "DIAGNOSTIC" && status !== "PRACTICE" && status !== "TRANSFER") {
      return fail("invalid_action", `cannot submit an answer while ${status}`);
    }
    const diag = ctx.ext.diagnostic;
    const diagItem = status === "DIAGNOSTIC" ? diag?.items[diag.index] : undefined;
    const currentId = status === "DIAGNOSTIC" ? diagItem?.questionId : ctx.ext.question?.id;
    if (currentId === undefined || input.questionId !== currentId) {
      return fail("wrong_question", "that is not the current question");
    }
    const dontKnow = input.dontKnow === true;
    if (!dontKnow && (input.response.trim() === "" || input.response.length > MAX_RESPONSE_CHARS)) {
      return fail("invalid_input", "response must be between 1 and 4000 characters");
    }
    const cached = ctx.curriculum.questions.find((x) => x.id === currentId);
    const extracted = cached === undefined || isExtractedQuestionSource(cached.source);
    const liveItem = extracted ? await getExtractedGradingQuestion(db, userId, currentId, { curriculumId: ctx.curriculum.id }) : null;
    const liveKey = extracted ? null : await getLegacyGradingKey(db, ctx.curriculum.id, currentId);
    let q: Question;
    let keyWithheld: boolean;
    if (extracted) {
      if (liveItem === null) return fail("not_found", "question not found");
      q = liveItem.question;
      if (liveItem.needsDiagram || liveItem.needsTag || q.concept_ids.length === 0 ||
        (diagItem !== undefined && !q.concept_ids.includes(diagItem.conceptId))) {
        return fail("wrong_question", "This question is no longer available in this session.");
      }
      keyWithheld = q.key_status !== "verified" || !keyCountsForMastery(q.key_status, q.key_class ?? null);
    } else {
      if (liveKey === null) return fail("not_found", "question not found");
      if (liveKey.retiredId !== null || liveKey.templateStatus === "retired" || ctx.retiredTemplateIds.has(currentId) ||
        (cached.template_id !== undefined && ctx.retiredTemplateIds.has(cached.template_id))) {
        return fail("wrong_question", "This question has been retired.");
      }
      const { expected_answer: _answer, rubric: _rubric, key_status: _status, ...cachedContent } = cached;
      q = {
        ...cachedContent,
        ...(liveKey.expectedAnswer !== null && { expected_answer: liveKey.expectedAnswer }),
        ...(liveKey.rubric !== null && { rubric: liveKey.rubric }),
        ...(liveKey.status !== null && { key_status: liveKey.status }),
      };
      keyWithheld = liveKey.status !== null && liveKey.status !== "verified";
      if (q.expected_answer !== cached.expected_answer || JSON.stringify(q.rubric) !== JSON.stringify(cached.rubric) || q.key_status !== cached.key_status) {
        env.forgetCurriculum(ctx.curriculum.slug);
      }
    }

    const preservesTable = q.answer_type === "exact_value" && q.language === "sql";
    const response = dontKnow ? DONT_KNOW_RESPONSE : preservesTable ? input.response : input.response.trim();
    const conceptId =
      diagItem?.conceptId ?? (q.concept_ids.includes(state.concept_id) ? state.concept_id : (q.concept_ids[0] ?? state.concept_id));
    const concept = conceptOf(ctx.curriculum, conceptId);
    if (concept === null) return fail("not_found", "concept not found");

    const scope = scopeFor(ctx);
    // The final answer and the working are checked independently (two sandbox runs side by side); working only adds notes.
    const wantsWorking = !dontKnow && input.working !== undefined && acceptsWorking(q);
    const [graded, working] = keyWithheld
      ? [WITHHELD_KEY_GRADE, null]
      : dontKnow ? [DONT_KNOW_GRADE, null]
      : await Promise.all([grade(scope, q, response), wantsWorking ? gradeWorking(q, response, input.working ?? "", env.mathChecker) : Promise.resolve(null)]);
    const outcome = graded.outcome;
    const badStep = firstInvalidStep(working);
    const hintLevel = status === "DIAGNOSTIC" ? 0 : maxHint(ctx.ext);
    const diagnosis: Diagnosis | null = keyWithheld ? null : dontKnow
      ? dontKnowDiagnosis(q, concept)
      : "wrongForm" in graded
        ? wrongFormDiagnosis()
        : outcome === "incorrect" || outcome === "partially_correct"
          ? await diagnose(env, scope, ctx.curriculum, concept, q, response, status !== "DIAGNOSTIC", graded.misconceptionId, working)
          : null;

    const isLastDiagnostic = status === "DIAGNOSTIC" && diag !== null && diag.index + 1 >= diag.items.length;
    const next: Step | null = isLastDiagnostic
      ? await afterDiagnosticStep(ctx, scope, {
          conceptId,
          question: q,
          attempt: {
            id: "preview",
            outcome,
            max_hint_level: 0,
            variant_group: q.variant_group,
            is_transfer: q.is_transfer,
            created_at: env.now().toISOString(),
          },
        })
      : null;

    const committed = await commit(ctx, scope, async (tx) => {
      if (liveKey !== null) {
        const current = await getLegacyGradingKey(tx, ctx.curriculum.id, currentId, true);
        if (JSON.stringify(current) !== JSON.stringify(liveKey)) throw new ConflictSignal("key_changed");
      }
      if (liveItem !== null) {
        const current = await getExtractedGradingQuestion(tx, userId, currentId, { lock: true, curriculumId: ctx.curriculum.id });
        if (JSON.stringify(current) !== JSON.stringify(liveItem)) throw new ConflictSignal("key_changed");
      }
      const attempt = await recordAttempt(tx, userId, {
        sessionId,
        questionId: q.id,
        conceptId,
        response,
        outcome,
        gradedBy: graded.gradedBy,
        maxHintLevel: hintLevel,
        selfReportedConfidence: input.selfReportedConfidence,
        ...(graded.reasoningQuality !== null && { reasoningQuality: graded.reasoningQuality }),
        ...(working !== null && { working }),
      });
      if (attempt === null) throw new Error("attempt could not be recorded for an owned session");
      if (hintLevel > 0) await attachHintsToAttempt(tx, userId, { sessionId, questionId: q.id, attemptId: attempt.id });
      if (diagnosis !== null) {
        await recordErrorDiagnosis(tx, userId, {
          attemptId: attempt.id,
          errorType: diagnosis.errorType,
          misconceptionTypeId: diagnosis.misconceptionId,
          explanation: diagnosis.explanation,
          confidence: diagnosis.confidence,
        });
        if (diagnosis.misconceptionId !== null) await upsertStudentMisconception(tx, userId, diagnosis.misconceptionId, env.now());
      }
      // "Independent" matches core's rule: at most the first (nudge) hint.
      if (outcome === "correct" && hintLevel <= 1) await resolveConceptMisconceptions(tx, userId, conceptId, env.now());

      if (status === "DIAGNOSTIC") {
        if (next === null) {
          const idx = (diag?.index ?? 0) + 1;
          return {
            state,
            ext: { ...ctx.ext, diagnostic: { items: diag?.items ?? [], index: idx } },
            value: undefined,
          };
        }
        const diagnosticConcepts = [...new Set([
          ...(diag?.items ?? []).map((i) => i.conceptId),
          ...(next.taught === undefined ? [] : [next.taught]),
        ])].sort();
        await lockMasteryRecordsTx(tx, userId, diagnosticConcepts);
        for (const id of diagnosticConcepts.filter((id) => (diag?.items ?? []).some((i) => i.conceptId === id))) {
          await applyFor(env, tx, userId, id, false, true);
        }
        const rec = prerequisiteOfferRecommendation(next) ?? recommend(ctx.curriculum, ctx.stored.targetConceptId, await masteryMap(tx, userId));
        await storeRecommendation(tx, userId, sessionId, rec);
        if (next.taught !== undefined) await applyFor(env, tx, userId, next.taught, true, true);
        return { state: next.state, ext: next.ext, value: undefined };
      }

      if (outcome === "insufficient_evidence") {
        const eq = ctx.ext.question;
        return {
          state,
          ext: { ...ctx.ext, question: eq === null ? null : { ...eq, ungradedNotice: keyWithheld ? AI_NOTICE_VARIANTS.unverified : UNGRADED_NOTICE } },
          value: undefined,
        };
      }

      // A review answer is ordinary evidence: the same mastery rules (G-012) run on it, so a pass can earn MASTERED.
      const reviewing = state.mode === "review";
      const stateBefore = reviewing ? ((await getMasteryRecord(tx, userId, conceptId))?.state ?? "UNKNOWN") : "UNKNOWN";
      const applied = await applyFor(env, tx, userId, conceptId, ctx.ext.taught.includes(conceptId));
      if (!reviewing) {
        const due = await reviewableConcepts(tx, userId, env.now(), ctx.curriculum, await seenQuestions(tx, userId), ctx.retiredTemplateIds, ctx.selectionLanguage);
        await storeRecommendation(tx, userId, sessionId, recommend(ctx.curriculum, ctx.stored.targetConceptId, await masteryMap(tx, userId), due));
      }
      const plan = ctx.ext.review;
      const review =
        reviewing && plan !== null
          ? {
              ...plan,
              results: [
                ...plan.results,
                {
                  conceptId,
                  attemptId: attempt.id,
                  outcome,
                  maxHintLevel: hintLevel,
                  stateBefore,
                  stateAfter: applied.state,
                  nextReviewAt: (await getMasteryRecord(tx, userId, conceptId))?.nextReviewAt?.toISOString() ?? null,
                },
              ],
            }
          : plan;

      const nextState = step(state, { type: "answer_submitted", outcome });
      const right = outcome === "correct" ? (graded.right ?? "Your answer is correct.") : (graded.right ?? (outcome === "partially_correct" ? "Part of your answer is right." : null));
      const wrong = wrongText(outcome, graded.wrong, badStep === null ? null : invalidStepNote(badStep));
      return {
        state: nextState,
        ext: {
          ...cleared(ctx.ext),
          review,
          feedback: {
            questionId: q.id,
            attemptId: attempt.id,
            outcome,
            response: response.slice(0, STORED_RESPONSE_CHARS),
            errorType: diagnosis?.errorType ?? null,
            whatWasRight: right,
            whatWasWrong: wrong,
            why: diagnosis?.explanation ?? null,
            nextCorrection: diagnosis?.nextCorrection ?? null,
            misconceptionId: diagnosis?.misconceptionId ?? null,
          },
        },
        value: undefined,
      };
    });
    if (!committed.ok) return committed;
    return viewOf(userId, sessionId);
  }

  async function requestHint(
    userId: string,
    sessionId: string,
    input: Parameters<LearningService["requestHint"]>[2],
  ): Promise<Result<HintResult>> {
    const loaded = await loadCtx(userId, sessionId);
    if (!loaded.ok) return loaded;
    const ctx = loaded.value;
    const status = ctx.stored.state.status;
    if (status !== "PRACTICE" && status !== "TRANSFER") return fail("invalid_action", `hints are not available while ${status}`);
    const eq = ctx.ext.question;
    if (eq === null || eq.id !== input.questionId) return fail("wrong_question", "that is not the current question");
    const level = maxHint(ctx.ext) + 1;
    if (level > MAX_HINT_LEVEL) return fail("hint_limit", "all hint levels have been used");
    // A review answer must stay independent to count, so a review offers the nudge and nothing more.
    if (ctx.stored.state.mode === "review" && level > REVIEW_HINT_CAP) return fail("hint_limit", "a review allows only the first hint");
    if (level === MAX_HINT_LEVEL && input.confirmFullSolution !== true) {
      return fail("confirmation_required", "the full solution needs confirmFullSolution: true");
    }
    const q = ctx.curriculum.questions.find((x) => x.id === eq.id);
    const concept = conceptOf(ctx.curriculum, ctx.stored.state.concept_id);
    if (q === undefined || concept === null) return fail("not_found", "question not found");

    const scope = scopeFor(ctx);
    const hint = await generateHint(env, scope, concept, q, level, eq.hints.map((h) => h.text));
    if (hint === null) return fail("hint_unavailable", "a hint is not available right now; try again later");

    const committed = await commit(ctx, scope, async (tx) => {
      await recordHintEvent(tx, userId, { sessionId, questionId: q.id, level, content: hint.text });
      return {
        state: ctx.stored.state,
        ext: { ...ctx.ext, question: { ...eq, hints: [...eq.hints, { level, text: hint.text, fallback: hint.fallback }] } },
        value: { level, text: hint.text, fallback: hint.fallback },
      };
    });
    return committed;
  }

  // States with a concept on screen and no answer being graded; paused and finished sessions have nothing to discuss.
  const TUTOR_STATES = new Set(["TEACHING", "PRACTICE", "TRANSFER", "FEEDBACK", "RETEACH", "PREREQUISITE_CHECK"]);
  const MAX_TUTOR_MESSAGE_CHARS = 1000;
  const MAX_TUTOR_HISTORY = 10;

  async function askTutor(
    userId: string,
    sessionId: string,
    input: Parameters<LearningService["askTutor"]>[2],
  ): Promise<Result<TutorReplyResult>> {
    const message = input.message.trim();
    if (message === "" || message.length > MAX_TUTOR_MESSAGE_CHARS) return fail("invalid_input", "the message is empty or too long");
    const loaded = await loadCtx(userId, sessionId);
    if (!loaded.ok) return loaded;
    const ctx = loaded.value;
    const state = ctx.stored.state;
    if (ctx.ext.prerequisite?.moduleId !== undefined) return fail("invalid_action", "the tutor is not available while choosing a course");
    if (!TUTOR_STATES.has(state.status)) return fail("invalid_action", `the tutor is not available while ${state.status}`);
    // A review answer only counts when it is independent, and the tutor is help on the same footing as a hint.
    if (state.mode === "review") return fail("invalid_action", "the tutor is not available during a review");
    const concept = conceptOf(ctx.curriculum, state.concept_id);
    if (concept === null) return fail("not_found", "concept not found");
    const eq = ctx.ext.question;
    const question = eq === null ? null : (ctx.curriculum.questions.find((x) => x.id === eq.id) ?? null);
    // Client-held history is only conversational context: it is capped and fenced, and never trusted for state.
    const history = input.history
      .slice(-MAX_TUTOR_HISTORY)
      .map((t) => ({ from: t.from, text: t.text.slice(0, MAX_TUTOR_MESSAGE_CHARS) }));
    const out = await generateTutorReply(env, scopeFor(ctx), ctx.curriculum, concept, question, history, message);
    if (out === null) return fail("tutor_unavailable", "the tutor is not available right now");
    // Soft evidence: it opens or counts a mix-up so teaching addresses it, and never touches grades or mastery.
    if (out.observedMisconceptionId !== null) await recordChatMisconceptionSignal(db, userId, out.observedMisconceptionId, env.now());
    return ok({ reply: out.reply });
  }

  async function continueSession(userId: string, sessionId: string, opts: ContinueOptions = {}): Promise<Result<SessionView>> {
    const loaded = await loadCtx(userId, sessionId);
    if (!loaded.ok) return loaded;
    const ctx = loaded.value;
    const scope = scopeFor(ctx);
    const state = ctx.stored.state;

    const built = await buildContinue(ctx, scope, state, opts.deferExplanation === true);
    if (!("state" in built)) return built;
    return commitStep(ctx, scope, built);
  }

  // Explanations being generated in this process, by session: a same-process duplicate waits here without
  // touching the database. Duplicates in other processes are stopped by the claim in session_data instead.
  const generating = new Map<string, Promise<Result<SessionView>>>();

  /** Produces the explanation a deferred step is waiting for, streaming its prose to `sink`. */
  async function streamExplanation(userId: string, sessionId: string, sink: ProseSink): Promise<Result<SessionView>> {
    const key = `${userId}:${sessionId}`;
    const inFlight = generating.get(key);
    if (inFlight !== undefined) {
      // Wait for the first, then look again: if it committed, nothing is pending and the saved view comes back
      // without a model call; if it was abandoned (the student reloaded), this request generates it instead.
      await inFlight.catch(() => undefined);
      if (sink.signal?.aborted === true) return viewOf(userId, sessionId);
      return streamExplanation(userId, sessionId, sink);
    }
    const run = streamExplanationOnce(userId, sessionId, sink);
    generating.set(key, run);
    try {
      return await run;
    } finally {
      generating.delete(key);
    }
  }

  const hasPendingExplanation = (ctx: Ctx): boolean => {
    const status = ctx.stored.state.status;
    return (status === "TEACHING" && ctx.ext.teaching?.pending === true) || (status === "RETEACH" && ctx.ext.reteach?.pending !== undefined);
  };
  const claimIsLive = (ext: Ext): boolean => ext.explaining !== undefined && Date.parse(ext.explaining) > env.now().getTime();

  /**
   * Claims the pending explanation (version-checked, so one request wins across every process), then generates it.
   * A request that finds a live claim waits for that result instead of making a second Teacher call.
   */
  async function streamExplanationOnce(userId: string, sessionId: string, sink: ProseSink): Promise<Result<SessionView>> {
    // Bounded: a claim lives EXPLAIN_CLAIM_MS, so waiting longer than that means it was abandoned and can be taken.
    const deadline = Date.now() + EXPLAIN_CLAIM_MS + 5_000;
    for (;;) {
      const loaded = await loadCtx(userId, sessionId);
      if (!loaded.ok) return loaded;
      const ctx = loaded.value;
      if (!hasPendingExplanation(ctx)) return ok(await buildView(env, ctx));
      if (claimIsLive(ctx.ext)) {
        if (sink.signal?.aborted === true || Date.now() > deadline) return ok(await buildView(env, ctx));
        await sleep(EXPLAIN_POLL_MS);
        continue;
      }
      const until = new Date(env.now().getTime() + EXPLAIN_CLAIM_MS).toISOString();
      const claimed = await commit(ctx, scopeFor(ctx), () =>
        Promise.resolve({ state: ctx.stored.state, ext: { ...ctx.ext, explaining: until }, value: undefined }),
      );
      // Another request changed the session first (often: took the claim); look again.
      if (!claimed.ok && claimed.error.code === "conflict") continue;
      if (!claimed.ok) return claimed;
      const fresh = await loadCtx(userId, sessionId);
      if (!fresh.ok) return fresh;
      return generateClaimed(fresh.value, sink);
    }
  }

  /** Gives the claim back, so the next visit generates at once instead of waiting for the claim to expire. */
  async function releaseClaim(ctx: Ctx): Promise<void> {
    await commit(ctx, scopeFor(ctx), () => Promise.resolve({ state: ctx.stored.state, ext: withoutClaim(ctx.ext), value: undefined }));
  }

  async function generateClaimed(ctx: Ctx, sink: ProseSink): Promise<Result<SessionView>> {
    // Every way out that does not save the explanation gives the claim back (see the finally block).
    let saved = false;
    try {
      // Nothing left to generate (finished elsewhere between the claim and now): show what is saved.
      if (!hasPendingExplanation(ctx)) return ok(await buildView(env, ctx));
      const generated = await generatePending(ctx, sink);
      if (!generated.ok) return generated;
      // The student left mid-stream: keep the step pending so the next visit generates it again.
      if (sink.signal?.aborted === true) {
        await releaseClaim(ctx);
        saved = true; // released already
        return await viewOf(ctx.userId, ctx.stored.id);
      }
      const committed = await commitStep(ctx, scopeFor(ctx), { state: ctx.stored.state, ext: generated.value });
      saved = committed.ok;
      return committed;
    } finally {
      if (!saved) await releaseClaim(ctx).catch(() => undefined);
    }
  }

  /** The step content with its explanation filled in, or why it could not be produced. */
  async function generatePending(ctx: Ctx, sink: ProseSink): Promise<Result<Ext>> {
    const scope = scopeFor(ctx);
    const state = ctx.stored.state;
    const base = withoutClaim(ctx.ext);
    if (state.status === "TEACHING" && base.teaching?.pending === true) {
      const concept = conceptOf(ctx.curriculum, base.teaching.conceptId);
      if (concept === null) return fail("not_found", "concept not found");
      const t = await generateTeaching(env, scope, ctx.curriculum, concept, sink);
      return ok({ ...base, teaching: { conceptId: concept.id, text: t.text, fallback: t.fallback, worked: t.worked } });
    }
    if (state.status === "RETEACH" && base.reteach?.pending !== undefined) {
      const pending = base.reteach.pending;
      const concept = conceptOf(ctx.curriculum, state.concept_id);
      if (concept === null) return fail("not_found", "concept not found");
      const q = ctx.curriculum.questions.find((x) => x.id === pending.questionId);
      const r =
        q === undefined
          ? { text: concept.description, fallback: true }
          : await generateReteach(env, scope, ctx.curriculum, concept, q, pending.response, pending, sink);
      return ok({ ...base, reteach: { text: r.text, fallback: r.fallback } });
    }
    return fail("invalid_action", "nothing is pending");
  }

  async function buildContinue(
    ctx: Ctx,
    scope: Scope,
    state: SessionState,
    defer: boolean,
  ): Promise<Step | { ok: false; error: LearningError }> {
    const invalid = fail("invalid_action", `nothing to continue from ${state.status}`);
    if (state.mode === "review") return continueReview(ctx, state, invalid);
    switch (state.status) {
      case "TEACHING":
        if (ctx.ext.prerequisite?.moduleId !== undefined) {
          const mastery = await masteryMap(db, ctx.userId);
          const local = recommend(ctx.curriculum, state.concept_id, mastery);
          return startConceptStep(ctx, scope, state, local, mastery, { defer });
        }
        // An explanation still being generated must be finished (or fall back) before the student moves on.
        if (ctx.ext.teaching?.pending === true) return invalid;
        return questionStep(ctx, scope, step(state, { type: "teaching_done" }), "practice");
      case "RETEACH":
        if (ctx.ext.reteach?.pending !== undefined) return invalid;
        return questionStep(ctx, scope, step(state, { type: "reteach_done" }), "retry");
      case "PRACTICE":
      case "TRANSFER": {
        const eq = ctx.ext.question;
        if (eq === null || eq.ungradedNotice === null) return invalid;
        return questionStep(ctx, scope, state, eq.purpose);
      }
      case "FEEDBACK":
        return continueFromFeedback(ctx, scope, state, defer);
      case "PREREQUISITE_CHECK": {
        const pre = ctx.ext.prerequisite;
        const target = pre?.moduleId === undefined ? (pre?.conceptId ?? state.concept_id) : state.concept_id;
        const next = step(state, { type: "prerequisite_check_done", concept_id: target });
        return teachingStep(ctx, scope, next, target, defer);
      }
      case "NEXT_ACTION":
      case "MASTERY_UPDATE": {
        const summary = ctx.ext.summary;
        if (summary === null) return invalid;
        const mastery = await masteryMap(db, ctx.userId);
        const route = routeFor(
          { action: summary.nextAction.action, concept_id: summary.nextAction.conceptId, reason: summary.nextAction.reason },
          mastery,
        );
        if (route.kind === "external") return invalid;
        const from: SessionState = state.status === "MASTERY_UPDATE" ? step(state, { type: "mastery_updated" }) : state;
        if (route.kind === "complete") {
          return { state: step(from, { type: "next_action_chosen", action: "complete" }), ext: cleared(ctx.ext) };
        }
        if (summary.nextAction.action === "advance") {
          const next = await recommendWithModuleLinks(db, ctx.userId, ctx.stored.courseId, ctx.curriculum, route.conceptId, mastery);
          if (next.module_id !== undefined) {
            const parked = step(from, { type: "next_action_chosen", action: "teach", concept_id: route.conceptId });
            return startConceptStep(ctx, scope, parked, next, mastery, { defer });
          }
        }
        const chosen = step(from, { type: "next_action_chosen", action: route.kind, concept_id: route.conceptId });
        return route.kind === "teach" ? teachingStep(ctx, scope, chosen, route.conceptId, defer) : questionStep(ctx, scope, chosen, "practice");
      }
      case "CREATED":
      case "DIAGNOSTIC":
      case "COMPLETED":
      case "PAUSED":
        return invalid;
    }
  }

  /** Review sessions move between due concepts and the results screen only; there is no reteach, retry or transfer. */
  async function continueReview(ctx: Ctx, state: SessionState, invalid: { ok: false; error: LearningError }): Promise<Step | { ok: false; error: LearningError }> {
    const plan = ctx.ext.review;
    switch (state.status) {
      case "PRACTICE": {
        // An ungradable answer: ask a different fresh question on the same concept, or the same one again.
        const eq = ctx.ext.question;
        if (eq === null || eq.ungradedNotice === null) return invalid;
        const seen = await seenQuestions(db, ctx.userId);
        const next = pickReviewQuestion(ctx.curriculum, state.concept_id, { ids: [...seen.ids, eq.id], groups: seen.groups }, ctx.retiredTemplateIds, ctx.selectionLanguage);
        const id = next?.id ?? eq.id;
        return { state, ext: { ...ctx.ext, question: { id, purpose: "practice", hints: next === null ? eq.hints : [], ungradedNotice: null } } };
      }
      case "FEEDBACK": {
        if (plan === null) return invalid;
        const seen = await seenQuestions(db, ctx.userId);
        // The next concept that still has something fresh to ask; ones whose bank ran dry meanwhile are skipped.
        for (let i = plan.index + 1; i < plan.queue.length; i++) {
          const conceptId = plan.queue[i];
          const q = conceptId === undefined ? null : pickReviewQuestion(ctx.curriculum, conceptId, seen, ctx.retiredTemplateIds, ctx.selectionLanguage);
          if (conceptId === undefined || q === null) continue;
          return {
            state: step(state, { type: "review_next", concept_id: conceptId }),
            ext: {
              ...cleared(ctx.ext),
              taught: ctx.ext.taught.includes(conceptId) ? ctx.ext.taught : [...ctx.ext.taught, conceptId],
              question: { id: q.id, purpose: "practice", hints: [], ungradedNotice: null },
              review: { ...plan, index: i },
            },
          };
        }
        return { state: step(state, { type: "feedback_acknowledged" }), ext: cleared(ctx.ext) };
      }
      case "MASTERY_UPDATE":
      case "NEXT_ACTION": {
        const from = state.status === "MASTERY_UPDATE" ? step(state, { type: "mastery_updated" }) : state;
        return { state: step(from, { type: "next_action_chosen", action: "complete" }), ext: cleared(ctx.ext) };
      }
      default:
        return invalid;
    }
  }

  async function continueFromFeedback(ctx: Ctx, scope: Scope, state: SessionState, defer: boolean): Promise<Step> {
    const fb = ctx.ext.feedback;
    const from = state.feedback?.from ?? "practice";
    if (from === "transfer") {
      const done = step(step(state, { type: "feedback_acknowledged" }), { type: "mastery_updated" });
      return summaryStep(ctx, done);
    }
    if (state.feedback?.outcome === "correct") {
      const seen = await seenQuestions(db, ctx.userId);
      if ((await pickOrTopUp(ctx, scope, state.concept_id, "transfer", seen)) === null) {
        // No transfer item left: treat the practice as the closing step and summarise.
        const asTransfer: SessionState = { ...state, feedback: { from: "transfer", outcome: "correct" } };
        return summaryStep(ctx, step(step(asTransfer, { type: "feedback_acknowledged" }), { type: "mastery_updated" }));
      }
      return questionStep(ctx, scope, step(state, { type: "feedback_acknowledged" }), "transfer");
    }
    const next = step(state, { type: "feedback_acknowledged" });
    if (next.status === "PREREQUISITE_CHECK") {
      const mastery = await masteryMap(db, ctx.userId);
      const rec = await recommendWithModuleLinks(db, ctx.userId, ctx.stored.courseId, ctx.curriculum, state.concept_id, mastery);
      const conceptId = rec.action === "prerequisite_check" ? rec.concept_id : state.concept_id;
      const reason = rec.action === "prerequisite_check" ? rec.reason : "No weaker prerequisite was found, so we will revisit this concept from the start.";
      return { state: next, ext: { ...cleared(ctx.ext), prerequisite: { conceptId, reason, moduleId: rec.module_id } } };
    }
    const concept = conceptOf(ctx.curriculum, state.concept_id);
    const q = fb === null ? undefined : ctx.curriculum.questions.find((x) => x.id === fb.questionId);
    if (concept === null || fb === null || q === undefined) {
      return { state: next, ext: { ...cleared(ctx.ext), reteach: { text: concept?.description ?? "", fallback: true } } };
    }
    const diagnosis = { errorType: fb.errorType ?? "unknown", explanation: fb.why ?? "The answer was not correct." };
    if (defer) {
      const pending = { questionId: q.id, response: fb.response, ...diagnosis };
      return { state: next, ext: { ...cleared(ctx.ext), reteach: { text: "", fallback: false, pending } } };
    }
    const text = await generateReteach(env, scope, ctx.curriculum, concept, q, fb.response, diagnosis);
    return { state: next, ext: { ...cleared(ctx.ext), reteach: text } };
  }

  async function pauseResume(userId: string, sessionId: string, type: "pause" | "resume"): Promise<Result<SessionView>> {
    const loaded = await loadCtx(userId, sessionId);
    if (!loaded.ok) return loaded;
    const ctx = loaded.value;
    const r = transition(ctx.stored.state, { type });
    if (!r.ok) return fail("invalid_action", r.error);
    return commitStep(ctx, scopeFor(ctx), { state: r.state, ext: ctx.ext });
  }

  async function notesContext(
    userId: string,
    courseId: string,
    conceptId: string,
  ): Promise<Result<{ curriculum: Curriculum; conceptId: string }>> {
    const course = await getCourse(db, userId, courseId);
    if (course === null) return fail("not_found", "course not found");
    const curriculum = await env.curriculum(course.curriculumSlug);
    if (curriculum === null) return fail("curriculum_not_found", "curriculum not found");
    if (conceptOf(curriculum, conceptId) === null) return fail("not_found", "concept not found");
    return ok({ curriculum, conceptId });
  }

  async function getStudyNoteView(userId: string, courseId: string, conceptId: string): Promise<Result<StudyNoteView | null>> {
    const ctx = await notesContext(userId, courseId, conceptId);
    if (!ctx.ok) return ctx;
    const stored = await loadStudyNote(db, userId, conceptId, courseId);
    if (stored === null) return ok(null);
    const concept = conceptOf(ctx.value.curriculum, conceptId);
    if (concept === null) return fail("not_found", "concept not found");
    const hash = await currentHash(env, userId, ctx.value.curriculum, concept, courseId);
    const refreshed = await refreshNoteEvidence(env, stored, concept, hash);
    return ok({ id: stored.id, conceptName: concept.name, ...refreshed, visual: stored.visual, updatedAt: stored.updatedAt.toISOString() });
  }

  async function buildNoteView(userId: string, courseId: string, conceptId: string, force: boolean): Promise<Result<StudyNoteView>> {
    const ctx = await notesContext(userId, courseId, conceptId);
    if (!ctx.ok) return ctx;
    const concept = conceptOf(ctx.value.curriculum, conceptId);
    if (concept === null) return fail("not_found", "concept not found");
    const built = await buildNote(env, { userId, sessionId: null, budgetExceeded: false, thinkingLevel: await getThinkingLevel(db, userId) }, ctx.value.curriculum, concept, courseId, force);
    if (!built.ok) {
      if (built.code === "generation_failed") return fail("generation_failed", "study note rebuild failed");
      return built.code === "notes_locked"
        ? fail("notes_locked", "study notes unlock once the concept is developing")
        : fail("notes_limit", "daily notes limit reached; try again tomorrow");
    }
    const { id, content, visual, outOfDate, updatedAt } = built.note;
    return ok({ id, conceptName: concept.name, content, visual, outOfDate, updatedAt });
  }

  async function exportStudyNote(
    userId: string,
    courseId: string,
    conceptId: string,
  ): Promise<Result<{ title: string; markdown: string }>> {
    const result = await getStudyNoteView(userId, courseId, conceptId);
    if (!result.ok) return result;
    const note = result.value;
    if (note === null) return fail("not_found", "no study notes for this concept yet");
    return ok({ title: `${note.conceptName} study notes`, markdown: noteMarkdown(note.conceptName, note.content, note.visual) });
  }

  async function dashboardCourse(
    userId: string,
    c: Awaited<ReturnType<typeof listCourses>>[number],
    cur: Curriculum | undefined,
    stateOf: (conceptId: string) => DashboardCourse["mastery"][number]["state"],
    strengthOf: (conceptId: string) => number | null,
  ): Promise<DashboardCourse> {
    const mastery: DashboardCourse["mastery"] = [];
    for (const k of cur?.concepts ?? []) {
      const last = (await listMasteryEvents(db, userId, k.id)).at(-1);
      mastery.push({
        conceptId: k.id,
        name: k.name,
        state: stateOf(k.id),
        strength: strengthOf(k.id),
        latestEvent:
          last === undefined
            ? null
            : {
                rule: last.rule,
                fromState: last.fromState,
                toState: last.toState,
                evidenceAttemptIds: last.evidenceAttemptIds,
                createdAt: last.createdAt.toISOString(),
              },
      });
    }
    return {
      courseId: c.course.id,
      curriculumSlug: c.curriculumSlug,
      title: c.curriculumTitle,
      status: c.course.status,
      createdAt: c.course.createdAt.toISOString(),
      level: c.course.level,
      targetDate: c.course.targetDate?.toISOString() ?? null,
      mastery,
    };
  }

  async function getCourseProgress(userId: string, courseId: string): Promise<DashboardCourse | null> {
    const c = (await listCourses(db, userId)).find((x) => x.course.id === courseId);
    if (c === undefined) return null;
    const records = await listMasteryRecords(db, userId);
    const cur = (await env.curriculum(c.curriculumSlug)) ?? undefined;
    const strengthOf = await strengthLookup(userId);
    return dashboardCourse(userId, c, cur, (id) => records.find((r) => r.conceptId === id)?.state ?? "UNKNOWN", strengthOf);
  }

  /** Learner-model strength per concept as of now, from one read of the learner's attempts. */
  async function strengthLookup(userId: string, attempts?: ReturnType<typeof toMasteryAttempt>[]): Promise<(conceptId: string) => number | null> {
    const now = env.now().toISOString();
    const all = attempts ?? (await listUserAttempts(db, userId)).map(toMasteryAttempt);
    const byConcept = new Map<string, ReturnType<typeof toMasteryAttempt>[]>();
    for (const a of all) byConcept.set(a.concept_id, [...(byConcept.get(a.concept_id) ?? []), a]);
    return (conceptId) => estimateLearner(byConcept.get(conceptId) ?? [], now).shownStrength;
  }

  async function getDashboard(userId: string, utcOffsetMinutes = 0): Promise<Dashboard> {
    const courses = await listCourses(db, userId);
    const records = await listMasteryRecords(db, userId);
    const seen = await seenQuestions(db, userId);
    const retiredTemplateIds = new Set(await listExcludedIds(db));
    const curricula = new Map<string, Curriculum>();
    for (const c of courses) {
      const cur = await env.curriculum(c.curriculumSlug);
      if (cur !== null) curricula.set(c.curriculumSlug, cur);
    }
    const names = new Map<string, string>();
    for (const cur of curricula.values()) for (const k of cur.concepts) names.set(k.id, k.name);
    const nameOf = (id: string): string => names.get(id) ?? id;
    const stateOf = (id: string) => records.find((r) => r.conceptId === id)?.state ?? "UNKNOWN";

    const dueReviews: Dashboard["dueReviews"] = [];
    for (const c of courses) {
      const cur = curricula.get(c.curriculumSlug);
      if (cur === undefined) continue;
      const due = await reviewableConcepts(db, userId, env.now(), cur, seen, retiredTemplateIds);
      for (const conceptId of due) {
        const record = records.find((r) => r.conceptId === conceptId);
        dueReviews.push({
          courseId: c.course.id,
          courseTitle: c.curriculumTitle,
          conceptId,
          conceptName: nameOf(conceptId),
          masteryState: record?.state ?? "PROFICIENT",
          dueAt: record?.nextReviewAt?.toISOString() ?? null,
        });
      }
    }

    const now = env.now().toISOString();
    const allAttempts = (await listUserAttempts(db, userId)).map(toMasteryAttempt);
    const strengthOf = await strengthLookup(userId, allAttempts);

    const dashCourses: Dashboard["courses"] = [];
    for (const c of courses) {
      dashCourses.push(await dashboardCourse(userId, c, curricula.get(c.curriculumSlug), stateOf, strengthOf));
    }
    const streak = computeStreak(allAttempts, now, utcOffsetMinutes);
    const progress: Dashboard["progress"] = {
      streak,
      dailyGoal: computeDailyGoal(allAttempts, now, dueReviews.length, utcOffsetMinutes),
      milestones: computeMilestones({
        attempts: allAttempts,
        streak,
        courses: dashCourses.map((c) => ({ courseId: c.courseId, title: c.title, states: c.mastery.map((m) => m.state) })),
      }),
      calibrationAdvice: calibrate(allAttempts).advice,
      fading: fadingSoon(allAttempts, dashCourses, now),
    };

    const weakConcepts: Dashboard["weakAreas"]["concepts"] = [];
    const seenConcepts = new Set<string>();
    for (const c of dashCourses) {
      for (const m of c.mastery) {
        if ((m.state === "DEVELOPING" || m.state === "REGRESSED") && !seenConcepts.has(m.conceptId)) {
          seenConcepts.add(m.conceptId);
          weakConcepts.push({ conceptId: m.conceptId, name: m.name, state: m.state });
        }
      }
    }
    const misconceptions = (await listStudentMisconceptions(db, userId))
      .filter((m) => m.status === "active")
      .map((m) => ({
        misconceptionId: m.misconceptionTypeId,
        conceptId: m.conceptId,
        conceptName: nameOf(m.conceptId),
        description: m.description,
        evidenceCount: m.evidenceCount,
        chatSignalCount: m.chatSignalCount,
      }));

    const recent = (await listUserAttempts(db, userId, { limit: RECENT_ACTIVITY })).map((a) => ({
      attemptId: a.id,
      conceptId: a.conceptId,
      conceptName: nameOf(a.conceptId),
      questionId: a.questionId,
      outcome: a.outcome,
      maxHintLevel: a.maxHintLevel,
      createdAt: a.createdAt.toISOString(),
    }));

    const sessions = await listSessions(db, userId);
    const resumableSessions: Dashboard["resumableSessions"] = [];
    const expiredOffers = new Set<string>();
    for (const s of sessions) {
      if (s.state.status === "COMPLETED") continue;
      const offer = activeExternalPrerequisite(s.state, readExt(s.state));
      const current = offer !== null && (await findWeakExternalPrerequisite(db, s, offer, stateOf(offer.conceptId))) !== null;
      if (offer !== null && !current) expiredOffers.add(s.id);
      resumableSessions.push({
        sessionId: s.id,
        courseId: s.courseId,
        courseTitle: courses.find((c) => c.course.id === s.courseId)?.curriculumTitle ?? "",
        mode: s.state.mode === "review" ? "review" : "learning",
        status: s.state.status,
        conceptId: s.state.concept_id,
        conceptName: nameOf(s.state.concept_id),
        startedAt: s.startedAt.toISOString(),
        ...(current && { externalPrerequisitePending: true }),
      });
    }
    // A stale offer can still be continued from its session. Its old recommendation should not displace another lesson.
    const latest = (await listRecommendations(db, userId)).find((rec) => rec.sessionId === null || !expiredOffers.has(rec.sessionId));
    const recommendedCourseId = sessions.find((s) => s.id === latest?.sessionId)?.courseId;
    const recommendedCourse = courses.find((c) => c.course.id === recommendedCourseId);
    const recommendedCurriculum = [...curricula.values()].find((cur) => cur.concepts.some((k) => k.id === latest?.conceptId));
    const mastery: MasteryMap = Object.fromEntries(records.map((r) => [r.conceptId, r.state]));
    return {
      progress,
      courses: dashCourses,
      dueReviews,
      weakAreas: { concepts: weakConcepts, misconceptions },
      recentActivity: recent,
      nextRecommendedAction:
        latest === undefined
          ? null
          : {
              action: latest.action,
              conceptId: latest.conceptId,
              conceptName: nameOf(latest.conceptId),
              courseId: recommendedCourse?.course.id ?? null,
              courseTitle: recommendedCourse?.curriculumTitle ?? null,
              reason: recommendedCurriculum === undefined ? latest.reason : explainNextAction(recommendedCurriculum, { action: latest.action as NextActionKind, concept_id: latest.conceptId, reason: latest.reason }, mastery),
              sessionId: latest.sessionId,
              createdAt: latest.createdAt.toISOString(),
            },
      resumableSessions,
    };
  }

  return {
    startCourse,
    startTopicCourse,
    startSession,
    getView,
    submitAnswer,
    requestHint,
    askTutor,
    continue: continueSession,
    streamExplanation,
    pause: (userId, sessionId) => pauseResume(userId, sessionId, "pause"),
    resume: (userId, sessionId) => pauseResume(userId, sessionId, "resume"),
    getDashboard,
    getCourseProgress,
    startReview,
    getCourseDetail: (userId, courseId) => courseDetailView(env, userId, courseId),
    getConceptMastery: (userId, courseId, conceptId) => conceptMasteryView(env, userId, courseId, conceptId),
    getSessionSummary: (userId, sessionId) => sessionSummaryView(env, userId, sessionId),
    reportQuestion: (userId, sessionId, input) => fileQuestionReport(env, userId, sessionId, input),
    reportContent: (userId, input) => fileContentReport(env, userId, input),
    getStudyNote: getStudyNoteView,
    requestStudyNote: (userId, courseId, conceptId) => buildNoteView(userId, courseId, conceptId, false),
    regenerateStudyNote: (userId, courseId, conceptId) => buildNoteView(userId, courseId, conceptId, true),
    exportStudyNote,
  };
}

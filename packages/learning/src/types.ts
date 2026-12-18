import type { TelemetryErrorHandler } from "./run-telemetry";
import type { Gateway } from "@tutorio/ai";
import type {
  AnswerType,
  CodeLanguage,
  DailyGoal,
  KeyStatus,
  EvidenceSummary,
  LearningGoal,
  MathChecker,
  Level,
  MasteryState,
  Milestone,
  NextActionKind,
  ReviewResult,
  Streak,
  StudyNoteContent,
  VisualSpec,
} from "@tutorio/core";
import type { Db } from "@tutorio/db";
import type { CourseOutline, WorkingStep } from "@tutorio/core";
import type { ProseSink, RunBuffer } from "./env";
import type { GenerationLimits, GenerationStats } from "./generation";
import type { RunTrace } from "./run-trace";
import type { CodeRunner } from "./sandbox";

export type Confidence = "low" | "medium" | "high";
export type AttemptOutcome = "correct" | "partially_correct" | "incorrect" | "insufficient_evidence";

/** Only the call surface is needed, so tests can pass a scripted fake. */
export type LlmGateway = Pick<Gateway, "call"> & Partial<Pick<Gateway, "stream">>;

export interface LearningLimits {
  /** Gateway calls (a call with provider failover counts once). Default 60. */
  maxLlmCallsPerSession: number;
}

export interface LearningServiceOptions {
  db: Db;
  gateway: LlmGateway;
  curriculumSlug?: string;
  now: () => Date;
  newId?: () => string;
  limits?: Partial<LearningLimits>;
  /** Pass the buffer whose `onRun` is wired into the gateway so failed provider attempts reach agent_run too. */
  runs?: RunBuffer;
  generation?: Partial<GenerationLimits>;
  /** Sandbox for verifying generated code questions by running them; without one they rely on the independent solve. */
  codeRunner?: CodeRunner | null;
  /** Maths equivalence checker for exact-value answers; build one with `createMathChecker(codeRunner)`. */
  mathChecker?: MathChecker | null;
  /** Statistics for every topic request; used by the generation benchmark. */
  onGenerationStats?: (stats: GenerationStats) => void;
  /** Told when an agent_run row could not be written (ids only); the request itself still succeeds. */
  onTelemetryError?: TelemetryErrorHandler;
}

export type LearningErrorCode =
  | "outline_not_kept"
  | "not_found"
  | "curriculum_not_found"
  | "invalid_target"
  | "invalid_input"
  | "invalid_action"
  | "wrong_question"
  | "confirmation_required"
  | "hint_limit"
  | "hint_unavailable"
  | "conflict"
  | "topic_not_supported"
  | "generation_failed"
  | "generation_limit"
  | "notes_locked"
  | "notes_limit"
  | "tutor_unavailable"
  | "report_limit"
  | "review_unavailable";

/** Facts a screen needs to explain a failure; never raw provider text. */
export interface LearningErrorDetails {
  /** `generation_limit`: when the oldest attempt in the window ages out and another becomes possible. */
  resetsAt?: string;
  /** `topic_not_supported`: the domain the planner placed the request in, when it got that far. */
  domain?: string;
}

export interface LearningError {
  code: LearningErrorCode;
  message: string;
  details?: LearningErrorDetails;
}

export type Result<T> = { ok: true; value: T } | { ok: false; error: LearningError };

export type AllowedAction = "submit_answer" | "request_hint" | "continue" | "pause" | "resume";

export interface Progress {
  /** 1-based position within the diagnostic, null outside it. */
  diagnostic: { current: number; total: number } | null;
  /** 1-based position within a review session, null in ordinary sessions. */
  review: { current: number; total: number } | null;
  masteryState: MasteryState;
  /** Position of the current concept in curriculum order. */
  concept: { position: number; total: number };
}

/** A question's answer status and the checks it passed (P-002). Never carries the answer. */
export interface QuestionCheck {
  status: KeyStatus;
  checks: string[];
}

/** Never carries expected_answer or rubric. */
export interface QuestionView {
  id: string;
  prompt: string;
  answerType: AnswerType;
  options: { id: string; text: string }[] | null;
  /** Highest hint level requested on this question so far (0 = none). */
  hintLevelUsed: number;
  /** Hints already shown, so a reload renders the same ladder. */
  hints: { level: number; text: string }[];
  /** How many hint levels this question offers: 5 in a lesson, fewer in a review (see `REVIEW_HINT_CAP`). */
  maxHintLevel: number;
  /** Show the optional "Show your working" field (exact-value maths questions). */
  acceptsWorking: boolean;
  /** For code questions: the language the student writes in (E-018). Absent on other questions. */
  codeLanguage?: CodeLanguage;
  /** Exact-value SQL keys are TSV result sets and need multiline, case-sensitive entry. */
  sqlOutput?: boolean;
  /** The answer status and checks passed, for the badge and the "How we checked this" sheet (P-002). */
  check: QuestionCheck;
}

export interface AttemptEvidence {
  attemptId: string;
  questionId: string;
  outcome: AttemptOutcome;
  maxHintLevel: number;
  variantGroup: string;
  isTransfer: boolean;
  createdAt: string;
}

export interface NextActionView {
  action: NextActionKind;
  conceptId: string;
  conceptName: string;
  reason: string;
}

export type FeedbackNextStep =
  | "reteach"
  | "transfer"
  | "prerequisite_check"
  | "mastery_summary"
  | "review_next"
  | "review_summary";

/**
 * The always-visible answer to "what am I learning, why, and what comes next". Plain text, built from session
 * state only, so it never shows agent output and costs no model call.
 */
export interface SessionContext {
  courseTitle: string;
  mode: "learning" | "review";
  /** Short label for the kind of screen, for example "Practice" or "Quick check on foundations". */
  stage: string;
  /** What the student is learning right now. */
  learning: string;
  /** Why this is the thing to do. */
  why: string;
  /** What happens after this screen. */
  next: string;
}

interface ViewBase {
  sessionId: string;
  courseId: string;
  conceptId: string;
  conceptName: string;
  context: SessionContext;
  progress: Progress;
  allowedActions: AllowedAction[];
  /** True once the per-session LLM budget forced a fallback. */
  budgetExceeded: boolean;
}

export interface DiagnosticQuestionView extends ViewBase {
  kind: "diagnostic_question";
  question: QuestionView;
}

export interface TeachingView extends ViewBase {
  kind: "teaching";
  explanation: string;
  /** True when the explanation is the stored concept description rather than generated text. */
  fallback: boolean;
  /** True while the explanation has not been generated yet; the client streams it from the teach endpoint. */
  pending: boolean;
  /** Faded worked example for a concept the learner has not started (R-010); null for ordinary teaching. */
  worked: WorkedExampleView | null;
}

export interface WorkedExampleView {
  example: { problem: string; steps: string[] };
  /** A similar problem with its last step held back for the learner to try, then reveal. Never graded. */
  completion: { problem: string; shownSteps: string[]; finalStep: string };
}

export interface PracticeQuestionView extends ViewBase {
  kind: "practice_question";
  phase: "practice" | "retry" | "transfer" | "review";
  question: QuestionView;
  /** Set when the last answer could not be graded reliably; no mastery change was made. */
  ungradedNotice: string | null;
}

export interface FeedbackView extends ViewBase {
  kind: "feedback";
  question: { id: string; prompt: string; check: QuestionCheck };
  /** What the student answered, shown back to them (a multiple-choice answer is the option's text). */
  yourAnswer: string | null;
  /** Highest hint level used on this question. */
  hintLevelUsed: number;
  outcome: "correct" | "partially_correct" | "incorrect";
  whatWasRight: string | null;
  whatWasWrong: string | null;
  why: string | null;
  nextCorrection: string | null;
  misconception: { id: string; description: string } | null;
  nextStep: FeedbackNextStep;
  /** Strength before and after this answer, for the moment-of-answer reward. Null fields until there is enough evidence. */
  strengthChange: { before: number | null; after: number | null };
  /** True when the grade came from a model marking free text against a guide rather than from an exact check. */
  gradedByAi: boolean;
  /** The student's working, one verdict per line (T-010); null when none was shown. */
  working: WorkingStep[] | null;
}

export interface ReteachView extends ViewBase {
  kind: "reteach";
  explanation: string;
  fallback: boolean;
  /** As for `TeachingView`. */
  pending: boolean;
}

export interface PrerequisiteCheckView extends ViewBase {
  kind: "prerequisite_check";
  prerequisite: { conceptId: string; name: string; masteryState: MasteryState };
  reason: string;
}

export interface ExternalPrerequisiteView extends ViewBase {
  kind: "external_prerequisite";
  destination: {
    conceptId: string;
    conceptName: string;
    moduleId: string;
    moduleCode: string;
    canStart: boolean;
  } | null;
}

export interface MasterySummaryView extends ViewBase {
  kind: "mastery_summary";
  masteryState: MasteryState;
  /** The rule that last changed this concept's state, with the attempts it cites. */
  event: { rule: string; fromState: MasteryState; toState: MasteryState; evidence: AttemptEvidence[] } | null;
  nextAction: NextActionView;
  /** True when practice for the concept ran out of unseen questions. */
  bankExhausted: boolean;
  /** How the concept's counted answers add up, with a ready-made sentence ("2 correct answers without hints, ..."). */
  evidenceSummary: EvidenceSummary;
  evidenceSentence: string;
  /** What is still missing for the next state, in plain language. */
  remaining: string[];
  /** What the next state would open up; null when there is nothing further. */
  unlocks: string | null;
  /** Mix-ups seen on this concept that have not been resolved. */
  activeMisconceptions: { id: string; description: string }[];
  /** Learner-model strength now, 0..100, or null until there are enough answers. Display only; the mastery rules alone change the state. */
  strength: number | null;
  /** How well stated confidence matched results on this concept, or null when there is not enough to say. */
  calibrationAdvice: string | null;
}

export interface ReviewedConcept {
  conceptId: string;
  name: string;
  outcome: AttemptOutcome;
  stateBefore: MasteryState;
  stateAfter: MasteryState;
  result: ReviewResult;
}

/** The result screen of a review session. `finished` once the session is completed. */
export interface ReviewSummaryView extends ViewBase {
  kind: "review_summary";
  results: ReviewedConcept[];
  finished: boolean;
}

export interface PausedView extends ViewBase {
  kind: "paused";
}

export interface CompletedView extends ViewBase {
  kind: "completed";
  mastery: { conceptId: string; name: string; state: MasteryState }[];
}

export type SessionView =
  | DiagnosticQuestionView
  | TeachingView
  | PracticeQuestionView
  | FeedbackView
  | ReteachView
  | PrerequisiteCheckView
  | ExternalPrerequisiteView
  | MasterySummaryView
  | ReviewSummaryView
  | PausedView
  | CompletedView;

export interface HintResult {
  level: number;
  text: string;
  /** True when the text is authored/generic/deterministic rather than freshly generated. */
  fallback: boolean;
}

export interface MasteryLatestEvent {
  rule: string;
  fromState: MasteryState;
  toState: MasteryState;
  evidenceAttemptIds: string[];
  createdAt: string;
}

export interface DashboardConceptMastery {
  conceptId: string;
  name: string;
  state: MasteryState;
  latestEvent: MasteryLatestEvent | null;
  /** Learner-model strength, 0..100, or null until there are enough answers to show it. Display only; never decides a state. */
  strength: number | null;
}

export interface DashboardCourse {
  courseId: string;
  curriculumSlug: string;
  title: string;
  status: string;
  createdAt: string;
  /** What the student told us when starting the course. */
  level: string | null;
  targetDate: string | null;
  mastery: DashboardConceptMastery[];
}

export interface DashboardWeakConcept {
  conceptId: string;
  name: string;
  state: "DEVELOPING" | "REGRESSED";
}

export interface DashboardMisconception {
  misconceptionId: string;
  conceptId: string;
  conceptName: string;
  description: string;
  evidenceCount: number;
  /** Times the tutor chat noticed it (soft evidence, never graded). */
  chatSignalCount: number;
}

export interface DashboardActivity {
  attemptId: string;
  conceptId: string;
  conceptName: string;
  questionId: string;
  outcome: AttemptOutcome;
  maxHintLevel: number;
  createdAt: string;
}

export interface DashboardRecommendation {
  action: string;
  conceptId: string;
  conceptName: string;
  courseId: string | null;
  courseTitle: string | null;
  reason: string;
  sessionId: string | null;
  createdAt: string;
}

export interface DashboardSession {
  sessionId: string;
  courseId: string;
  courseTitle: string;
  mode: "learning" | "review";
  externalPrerequisitePending?: true;
  status: string;
  conceptId: string;
  conceptName: string;
  startedAt: string;
}

export interface DashboardDueReview {
  courseId: string;
  courseTitle: string;
  conceptId: string;
  conceptName: string;
  masteryState: MasteryState;
  /** When it became due. */
  dueAt: string | null;
}

/** Progression the learner can chase, earned only by evidence (see core `progression.ts`). */
export interface DashboardProgress {
  streak: Streak;
  dailyGoal: DailyGoal;
  milestones: Milestone[];
  /** Advice from comparing stated confidence with results, or null when there is not enough to say. */
  calibrationAdvice: string | null;
  /** Concepts whose strength drops a label within two days if left alone, soonest first. */
  fading: DashboardFade[];
}

export interface DashboardFade {
  conceptId: string;
  conceptName: string;
  courseId: string;
  strengthNow: number;
  strengthThen: number;
  crossesAt: string;
}

export interface Dashboard {
  progress: DashboardProgress;
  courses: DashboardCourse[];
  /** Reviews due now that still have a fresh review question, in course then curriculum order. */
  dueReviews: DashboardDueReview[];
  weakAreas: { concepts: DashboardWeakConcept[]; misconceptions: DashboardMisconception[] };
  recentActivity: DashboardActivity[];
  nextRecommendedAction: DashboardRecommendation | null;
  resumableSessions: DashboardSession[];
}

export interface StartCourseInput {
  /** Falls back to the service-level curriculumSlug. */
  curriculumSlug?: string;
  selfReportedConfidence: Confidence;
  level?: string;
  targetDate?: Date;
}

export interface StartTopicCourseInput {
  topic: string;
  goal: LearningGoal;
  level: Level;
  selfReportedConfidence: Confidence;
  targetDate?: Date;
  /** The modules and topics the student confirmed; the planner keeps them in order (A-003b). Validated again here, never trusted from the web. */
  outline?: CourseOutline;
  /** Where the build reports its steps (D-39); set by the background job so the student can follow them. */
  trace?: RunTrace;
  /** The background job's id: reserving the daily attempt again under the same key (a resumed job) uses no second attempt. */
  reservationKey?: string;
}

export interface SubmitAnswerInput {
  questionId: string;
  /** Ignored when `dontKnow` is set. */
  response: string;
  selfReportedConfidence: Confidence;
  /** The student chose "I don't know" instead of guessing. */
  dontKnow?: boolean;
  /** Optional working, one step per line (T-010). Checked line by line; it never changes a correct final answer. */
  working?: string | undefined;
}

export interface RequestHintInput {
  questionId: string;
  /** Required for level 5, which shows the full solution. */
  confirmFullSolution?: boolean;
}

/** One message to the Socratic Tutor, with the conversation so far (kept by the client; nothing is stored). */
export interface AskTutorInput {
  message: string;
  history: { from: "student" | "tutor"; text: string }[];
}

export interface TutorReplyResult {
  reply: string;
}

export interface StudyNoteView {
  /** The stored note's id, so a report can name it. */
  id: string;
  conceptName: string;
  content: StudyNoteContent;
  visual: VisualSpec | null;
  outOfDate: boolean;
  updatedAt: string;
}

export interface ContinueOptions {
  deferExplanation?: boolean;
}

export interface LearningService {
  startCourse(userId: string, input: StartCourseInput): Promise<Result<string>>;
  /** Finds or generates a course for any topic (D-8); the target is the topic's own concept. */
  startTopicCourse(userId: string, input: StartTopicCourseInput): Promise<Result<{ courseId: string; targetConceptId: string }>>;
  startSession(userId: string, input: { courseId: string; targetConceptId?: string }): Promise<Result<string>>;
  getView(userId: string, sessionId: string): Promise<Result<SessionView>>;
  submitAnswer(userId: string, sessionId: string, input: SubmitAnswerInput): Promise<Result<SessionView>>;
  requestHint(userId: string, sessionId: string, input: RequestHintInput): Promise<Result<HintResult>>;
  /** The Socratic Tutor: guiding questions about the current concept and question, never the answer. */
  askTutor(userId: string, sessionId: string, input: AskTutorInput): Promise<Result<TutorReplyResult>>;
  /**
   * With `deferExplanation`, a step that ends in a teaching or re-teaching screen is saved with the explanation
   * still pending (no model call yet); `streamExplanation` then produces it while the student watches.
   */
  continue(userId: string, sessionId: string, opts?: ContinueOptions): Promise<Result<SessionView>>;
  /**
   * Generates the pending explanation of a teaching or re-teaching step, passing its prose to `sink` as it
   * arrives, then validates and saves it exactly as a non-streamed explanation. A reply that fails validation
   * (or the answer-leak check) is retracted through `sink.onDiscard` and replaced by the usual fallback text.
   * Does nothing when the step has no pending explanation, and saves nothing if `sink.signal` aborts.
   */
  streamExplanation(userId: string, sessionId: string, sink: ProseSink): Promise<Result<SessionView>>;
  pause(userId: string, sessionId: string): Promise<Result<SessionView>>;
  resume(userId: string, sessionId: string): Promise<Result<SessionView>>;
  /** `utcOffsetMinutes` sets where the learner's day starts for the streak and the daily goal (minutes ahead of UTC). */
  getDashboard(userId: string, utcOffsetMinutes?: number): Promise<Dashboard>;
  /** One enrolled course with mastery, or null when the user is not enrolled in it. */
  getCourseProgress(userId: string, courseId: string): Promise<DashboardCourse | null>;
  /** Starts a review session over the course's due concepts (G-013); fails with `review_unavailable` when none are due. */
  startReview(userId: string, input: { courseId: string }): Promise<Result<string>>;
  /** The course page: progress, every concept with its state and status, and the recommended next step. */
  getCourseDetail(userId: string, courseId: string): Promise<CourseDetail | null>;
  /** The concept page: state, evidence, what is still missing, mix-ups, review schedule and recent answers. */
  getConceptMastery(userId: string, courseId: string, conceptId: string): Promise<Result<ConceptMasteryView>>;
  /** What a session did: answers, state changes, what is still weak and what to do next. Works in any state. */
  getSessionSummary(userId: string, sessionId: string): Promise<Result<SessionSummary>>;
  /** Files a student's report that a question looks wrong; repeats are accepted and ignored. */
  reportQuestion(userId: string, sessionId: string, input: ReportQuestionInput): Promise<Result<{ created: boolean }>>;
  /** Files a student's report of a mistake in teaching text, feedback, a tutor reply or a study note (E-014). */
  reportContent(userId: string, input: ReportContentInput): Promise<Result<{ created: boolean }>>;
  getStudyNote(userId: string, courseId: string, conceptId: string): Promise<Result<StudyNoteView | null>>;
  requestStudyNote(userId: string, courseId: string, conceptId: string): Promise<Result<StudyNoteView>>;
  regenerateStudyNote(userId: string, courseId: string, conceptId: string): Promise<Result<StudyNoteView>>;
  exportStudyNote(userId: string, courseId: string, conceptId: string): Promise<Result<{ title: string; markdown: string }>>;
}

export type ReportReasonCode = "wrong_answer" | "unclear" | "typo" | "other";

export interface ReportQuestionInput {
  questionId: string;
  reason: ReportReasonCode;
  /** Optional, up to 500 characters; shown only to admins. */
  note?: string | undefined;
}

export type ContentReportReasonCode = "incorrect" | "unclear" | "other";

interface ContentReportBase {
  reason: ContentReportReasonCode;
  /** Optional, up to 500 characters; shown only to admins. */
  note?: string | undefined;
  /** The part the student is reporting, up to 600 characters. Required for a tutor reply, which is not stored. */
  excerpt?: string | undefined;
}

/** What a report is about. Teaching, feedback and tutor replies belong to a session; notes belong to a course concept. */
export type ReportContentInput =
  | (ContentReportBase & { kind: "teaching" | "feedback" | "tutor"; sessionId: string; conceptId: string })
  | (ContentReportBase & { kind: "notes"; courseId: string; conceptId: string });

export type ConceptStatus = "done" | "due_review" | "ready" | "needs_prerequisite" | "in_progress";

export interface CourseConcept {
  conceptId: string;
  name: string;
  description: string;
  state: MasteryState;
  status: ConceptStatus;
  /** Prerequisites that are not yet developing, by name, for the "builds on" hint. */
  blockedBy: string[];
  prerequisites: string[];
  evidenceSentence: string;
  nextReviewAt: string | null;
  /** The session paused or in progress for this concept, if any. */
  sessionId: string | null;
  /** Learner-model strength, 0..100, or null until there are enough answers to show it. Display only. */
  strength: number | null;
}

export interface CourseDetail {
  courseId: string;
  title: string;
  level: string | null;
  targetDate: string | null;
  daysToTarget: number | null;
  proficientCount: number;
  totalCount: number;
  concepts: CourseConcept[];
  recommended: { action: NextActionKind; conceptId: string; conceptName: string; reason: string };
  /** Concepts due for a review right now, in review order. */
  dueReviews: { conceptId: string; name: string }[];
  /** "Up next": concept ids in the order to work on them. */
  queue: string[];
  resumable: { sessionId: string; conceptName: string; status: string; mode: "learning" | "review" } | null;
}

export interface ConceptAttemptRow {
  attemptId: string;
  outcome: AttemptOutcome;
  maxHintLevel: number;
  isTransfer: boolean;
  createdAt: string;
}

export interface ConceptMasteryView {
  courseId: string;
  courseTitle: string;
  conceptId: string;
  name: string;
  description: string;
  state: MasteryState;
  evidenceSummary: EvidenceSummary;
  evidenceSentence: string;
  remaining: string[];
  lastChange: { rule: string; fromState: MasteryState; toState: MasteryState; at: string } | null;
  nextReviewAt: string | null;
  reviewDue: boolean;
  misconceptions: { id: string; description: string; status: "active" | "resolved"; seen: number }[];
  prerequisites: { conceptId: string; name: string; state: MasteryState }[];
  recent: ConceptAttemptRow[];
  hasNotes: boolean;
  /** An open session for this concept, so "Practice this" can resume instead of starting a second one. */
  sessionId: string | null;
}

export interface SessionSummary {
  sessionId: string;
  courseId: string;
  courseTitle: string;
  mode: "learning" | "review";
  status: string;
  startedAt: string;
  answered: number;
  correct: number;
  /** Answers that used a hint above the nudge. */
  helped: number;
  /** State changes recorded since the session began, for concepts in this course. */
  moved: { conceptId: string; name: string; fromState: MasteryState; toState: MasteryState }[];
  /** Concepts in this course that are still developing or have slipped, in plain language. */
  stillWeak: { conceptId: string; name: string; state: MasteryState; why: string }[];
  next: { action: NextActionKind; conceptId: string; conceptName: string; reason: string };
  resumable: boolean;
  /** True only when every concept in the course is proficient or mastered. */
  courseComplete: boolean;
}

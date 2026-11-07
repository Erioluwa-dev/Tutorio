import type { TelemetryErrorHandler } from "./run-telemetry";
import type { Gateway } from "@tutorio/ai";
import type { AnswerType, LearningGoal, MathChecker, Level, MasteryState, NextActionKind, StudyNoteContent, VisualSpec } from "@tutorio/core";
import type { Db } from "@tutorio/db";
import type { ProseSink, RunBuffer } from "./env";
import type { GenerationLimits, GenerationStats } from "./generation";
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
  | "tutor_unavailable";

export interface LearningError {
  code: LearningErrorCode;
  message: string;
}

export type Result<T> = { ok: true; value: T } | { ok: false; error: LearningError };

export type AllowedAction = "submit_answer" | "request_hint" | "continue" | "pause" | "resume";

export interface Progress {
  /** 1-based position within the diagnostic, null outside it. */
  diagnostic: { current: number; total: number } | null;
  masteryState: MasteryState;
  /** Position of the current concept in curriculum order. */
  concept: { position: number; total: number };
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
  maxHintLevel: 5;
  /** Show the optional "Show your working" field (exact-value maths questions). */
  acceptsWorking: boolean;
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

export type FeedbackNextStep = "reteach" | "transfer" | "prerequisite_check" | "mastery_summary";

interface ViewBase {
  sessionId: string;
  courseId: string;
  conceptId: string;
  conceptName: string;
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
}

export interface PracticeQuestionView extends ViewBase {
  kind: "practice_question";
  phase: "practice" | "retry" | "transfer";
  question: QuestionView;
  /** Set when the last answer could not be graded reliably; no mastery change was made. */
  ungradedNotice: string | null;
}

export interface FeedbackView extends ViewBase {
  kind: "feedback";
  question: { id: string; prompt: string };
  outcome: "correct" | "partially_correct" | "incorrect";
  whatWasRight: string | null;
  whatWasWrong: string | null;
  why: string | null;
  nextCorrection: string | null;
  misconception: { id: string; description: string } | null;
  nextStep: FeedbackNextStep;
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

export interface MasterySummaryView extends ViewBase {
  kind: "mastery_summary";
  masteryState: MasteryState;
  /** The rule that last changed this concept's state, with the attempts it cites. */
  event: { rule: string; fromState: MasteryState; toState: MasteryState; evidence: AttemptEvidence[] } | null;
  nextAction: NextActionView;
  /** True when practice for the concept ran out of unseen questions. */
  bankExhausted: boolean;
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
  | MasterySummaryView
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
}

export interface DashboardCourse {
  courseId: string;
  curriculumSlug: string;
  title: string;
  status: string;
  createdAt: string;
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
  reason: string;
  sessionId: string | null;
  createdAt: string;
}

export interface DashboardSession {
  sessionId: string;
  courseId: string;
  status: string;
  conceptId: string;
  conceptName: string;
  startedAt: string;
}

export interface DashboardDueReview {
  courseId: string;
  conceptId: string;
  conceptName: string;
}

export interface Dashboard {
  courses: DashboardCourse[];
  /** Reviews due now that still have an unseen practice question, grouped by enrolled course. */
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
  getDashboard(userId: string): Promise<Dashboard>;
  /** One enrolled course with mastery, or null when the user is not enrolled in it. */
  getCourseProgress(userId: string, courseId: string): Promise<DashboardCourse | null>;
  getStudyNote(userId: string, courseId: string, conceptId: string): Promise<Result<StudyNoteView | null>>;
  requestStudyNote(userId: string, courseId: string, conceptId: string): Promise<Result<StudyNoteView>>;
  regenerateStudyNote(userId: string, courseId: string, conceptId: string): Promise<Result<StudyNoteView>>;
  exportStudyNote(userId: string, courseId: string, conceptId: string): Promise<Result<{ title: string; markdown: string }>>;
}

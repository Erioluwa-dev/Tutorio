import {
  AI_NOTICE_VARIANTS,
  gradeAnswer,
  keyCountsForMastery,
  practiceUse,
  type AnswerType,
  type CodeLanguage,
  type KeyStatus,
  type PastItemType,
  type Question,
} from "@tutorio/core";
import { countRoleCallsSince, getAssignmentQuestionState, getPracticeItem, latestAttemptResponse, listRetiredQuestionIds, type PracticeItem } from "@tutorio/db";
import { gradeFreeText } from "../content";
import { fail, ok, type Env, type Scope } from "../env";
import { MAX_EVIDENCE_RESPONSE_CHARS, recordEvidenceAttempt, type AttemptMode } from "../evidence-attempts";
import type { AttemptOutcome, Result } from "../types";
import { PAST_EXPLAIN_ROLE, PastExplainSchema } from "./agents";
import { paperEnv, type PastPaperOptions } from "./env";
import { callPaperModel } from "./model";
import { explainPrompt } from "./prompts";

/** 20 explanations per student per day (E-005 AI usage). */
export const EXPLAIN_PER_DAY = 20;
const DAY_MS = 24 * 60 * 60_000;
/** A graded answer may need an LLM marking call and one escalation; nothing else is spent. */
const GRADE_BUDGET = { maxCalls: 3, maxTokens: 30_000 } as const;
const EXPLAIN_BUDGET = { maxCalls: 1, maxTokens: 30_000 } as const;

export type PracticeMode = Exclude<AttemptMode, "session" | "mock">;

export interface PracticeItemView {
  questionId: string;
  moduleId: string;
  paperLabel: string | null;
  year: number | null;
  number: string;
  /** A passage shared with other parts of the question. */
  stem: string | null;
  prompt: string;
  itemType: PastItemType;
  answerType: AnswerType;
  /** Never carries the key. */
  options: { id: string; text: string }[] | null;
  marks: number | null;
  keyStatus: KeyStatus | null;
  /** `ungraded`: answers are saved but not marked. `graded_with_caveat`: marked against a proposed answer. */
  use: "graded" | "graded_with_caveat" | "ungraded";
  /** The lines to show with the item: "This answer hasn't been verified yet." and the like. */
  notices: string[];
  needsDiagram: boolean;
  diagramNote: string | null;
  /** The student's own file, so the diagram page can be opened (D-20). */
  fileUploadId: string | null;
  conceptId: string;
  codeLanguage: CodeLanguage | null;
  /** They have answered it before, so "Explain" is available. */
  attempted: boolean;
}

export interface PracticeResult {
  attemptId: string;
  outcome: AttemptOutcome;
  keyStatus: KeyStatus | null;
  use: "graded" | "graded_with_caveat" | "ungraded";
  notices: string[];
  /** Whether this answer can move mastery (the key counts and the answer was marked). */
  countsTowardProgress: boolean;
  right: string | null;
  wrong: string | null;
  /** The reference answer, only for a verified or proposed closed answer, and only after answering. */
  correctAnswer: string | null;
}

export interface QuestionPracticeService {
  view(userId: string, questionId: string): Promise<Result<PracticeItemView>>;
  submit(userId: string, questionId: string, input: { response: string; working?: string[]; mode?: PracticeMode; conceptId?: string }): Promise<Result<PracticeResult>>;
  explain(userId: string, questionId: string): Promise<Result<{ explanation: string; caveat: string | null }>>;
}

export const UNVERIFIED_LINE = AI_NOTICE_VARIANTS.unverified;
export const NO_VERIFIED_ANSWER_CAVEAT = "There's no verified answer for this question yet, so this explanation shows the method and may not match the official answer.";

function noticesFor(use: PracticeItemView["use"], status: KeyStatus | null): string[] {
  if (use === "ungraded") return status === "disputed" ? [UNVERIFIED_LINE, "Someone reported a problem with this answer, so it is being checked."] : [UNVERIFIED_LINE];
  return use === "graded_with_caveat" ? [UNVERIFIED_LINE] : [];
}

/** The key as text for a closed answer, with the option's wording for multiple choice. Null for open and code answers. */
function keyText(item: PracticeItem): string | null {
  const q = item.question;
  if (q.expected_answer === undefined) return null;
  if (q.answer_type === "multiple_choice") {
    const opt = q.options?.find((o) => o.id === q.expected_answer);
    return opt === undefined ? q.expected_answer : `${opt.id}) ${opt.text}`;
  }
  return q.answer_type === "free_text" ? null : q.expected_answer;
}

/** The marking points of an open key, for the explainer. */
const pointsText = (q: Question): string | null => (q.rubric === undefined ? null : q.rubric.must_include.map((m) => `- ${m.description}`).join("\n"));

export function createQuestionPracticeService(opts: PastPaperOptions): QuestionPracticeService {
  const { db, now } = opts;
  const env: Env = paperEnv(opts);

  async function load(userId: string, questionId: string): Promise<PracticeItem | null> {
    const item = await getPracticeItem(db, userId, questionId);
    if (item === null) return null;
    if ((await listRetiredQuestionIds(db)).includes(questionId)) return null;
    return item;
  }

  async function view(userId: string, questionId: string): Promise<Result<PracticeItemView>> {
    const item = await load(userId, questionId);
    if (item === null) return fail("not_found", "question not found");
    const use = practiceUse(item.keyStatus);
    const q = item.question;
    return ok({
      questionId,
      moduleId: item.moduleId,
      paperLabel: item.paperLabel,
      year: item.year,
      number: item.number,
      stem: item.stem,
      prompt: item.ownPrompt,
      itemType: item.itemType,
      answerType: q.answer_type,
      options: q.options === undefined ? null : q.options.map((o) => ({ id: o.id, text: o.text })),
      marks: item.marks,
      keyStatus: item.keyStatus,
      use,
      notices: noticesFor(use, item.keyStatus),
      needsDiagram: item.needsDiagram,
      diagramNote: item.diagramNote,
      fileUploadId: item.uploadId,
      conceptId: q.concept_ids[0] ?? "",
      codeLanguage: q.answer_type === "code" ? (q.language ?? "python") : null,
      attempted: (await latestAttemptResponse(db, userId, questionId)) !== null,
    });
  }

  /** Marks the answer against the key, in code where it can be and with the rubric Evaluator where it cannot. */
  async function mark(scope: Scope, item: PracticeItem, response: string): Promise<{ outcome: AttemptOutcome; gradedBy: "deterministic" | "llm"; right: string | null; wrong: string | null; byAi: boolean }> {
    const q = item.question;
    const none = { outcome: "insufficient_evidence" as const, gradedBy: "deterministic" as const, right: null, wrong: null, byAi: false };
    if (q.expected_answer === undefined && q.rubric === undefined) return none;
    if (q.answer_type !== "free_text") {
      const det = await gradeAnswer(q, response, { mathChecker: env.mathChecker ?? null, codeExecutor: env.codeRunner });
      if (det.kind === "graded") return { outcome: det.outcome, gradedBy: "deterministic", right: det.right ?? null, wrong: det.note ?? null, byAi: false };
    }
    const g = await gradeFreeText(env, scope, q, response, "learning");
    return { outcome: g.outcome, gradedBy: "llm", right: g.right, wrong: g.wrong, byAi: true };
  }

  async function submit(
    userId: string,
    questionId: string,
    input: { response: string; working?: string[]; mode?: PracticeMode; conceptId?: string },
  ): Promise<Result<PracticeResult>> {
    const item = await load(userId, questionId);
    if (item === null) return fail("not_found", "question not found");
    const response = input.response.trim();
    if (response === "") return fail("invalid_input", "Write an answer first.");
    if (response.length > MAX_EVIDENCE_RESPONSE_CHARS) return fail("invalid_input", "That answer is too long.");
    // The persisted assignment state is authoritative. A caller cannot turn a Help-exposed item back into Guided.
    const assignmentState = item.source === "assignment" ? await getAssignmentQuestionState(db, userId, questionId) : null;
    if (item.source === "assignment" && assignmentState === null) return fail("not_found", "question not found");
    const mode: PracticeMode = item.source === "assignment"
      ? (assignmentState?.helpViewedAt !== null && assignmentState?.helpViewedAt !== undefined ? "assignment_help" : "assignment_guided")
      : input.mode ?? "past_paper";
    const allowed: readonly PracticeMode[] = item.source === "assignment" ? ["assignment_guided", "assignment_help"] : ["past_paper"];
    if (!allowed.includes(mode)) return fail("invalid_input", "That kind of practice isn't available for this question.");
    const conceptId = input.conceptId ?? item.question.concept_ids[0] ?? "";
    if (!item.question.concept_ids.includes(conceptId)) return fail("invalid_input", "That topic doesn't belong to this question.");

    const use = practiceUse(item.keyStatus);
    const scope: Scope = { userId, sessionId: null, budgetExceeded: false, spend: { tokens: 0, calls: 0, ...GRADE_BUDGET } };
    // An item without a verified or proposed key is never marked: the answer is saved, and that is all (D-10).
    const graded = use === "ungraded" ? { outcome: "insufficient_evidence" as const, gradedBy: "deterministic" as const, right: null, wrong: null, byAi: false } : await mark(scope, item, response);

    const recorded = await recordEvidenceAttempt(env, userId, {
      questionId,
      conceptId,
      response,
      outcome: graded.outcome,
      gradedBy: graded.gradedBy,
      mode,
      expectedKeyVersion: item.keyVersion,
      // An answer given after a Help solution was seen locks mastery out exactly as level-5 hints do (D-18, D-28).
      maxHintLevel: mode === "assignment_help" ? 5 : (assignmentState?.hintsUsed ?? 0),
    });
    if (!recorded.ok) return recorded;

    const notices = [...noticesFor(use, item.keyStatus), ...(graded.byAi ? [AI_NOTICE_VARIANTS.grade] : [])];
    const show = use !== "ungraded" && graded.outcome !== "insufficient_evidence";
    return ok({
      attemptId: recorded.value.attemptId,
      outcome: graded.outcome,
      keyStatus: item.keyStatus,
      use,
      notices,
      countsTowardProgress: recorded.value.mode !== "assignment_help" && graded.outcome !== "insufficient_evidence" && keyCountsForMastery(item.keyStatus, item.keyClass) && !item.needsDiagram,
      right: show ? graded.right : null,
      wrong: show ? graded.wrong : null,
      correctAnswer: use === "ungraded" || recorded.value.mode === "assignment_guided" ? null : keyText(item),
    });
  }

  async function explain(userId: string, questionId: string): Promise<Result<{ explanation: string; caveat: string | null }>> {
    const item = await load(userId, questionId);
    if (item === null || item.source === "assignment") return fail("not_found", "question not found");
    const response = await latestAttemptResponse(db, userId, questionId);
    // After an attempt only: the explanation may show the way to the answer.
    if (response === null) return fail("invalid_action", "Answer the question first, then ask for an explanation.");
    const since = new Date(now().getTime() - DAY_MS);
    if ((await countRoleCallsSince(db, userId, PAST_EXPLAIN_ROLE, since)) >= EXPLAIN_PER_DAY) {
      return fail("generation_limit", "You've used today's explanations. Try again tomorrow.");
    }
    const shown = item.keyStatus === "verified" || item.keyStatus === "proposed";
    const key = shown ? (keyText(item) ?? pointsText(item.question)) : null;
    const scope: Scope = { userId, sessionId: null, budgetExceeded: false, spend: { tokens: 0, calls: 0, ...EXPLAIN_BUDGET } };
    const out = await callPaperModel(env, scope, {
      tier: "standard",
      role: PAST_EXPLAIN_ROLE,
      ...explainPrompt({ stem: item.stem, prompt: item.ownPrompt, options: item.question.options ?? [], itemType: item.itemType, response, key }),
      schema: PastExplainSchema,
      inputReference: `question:${questionId}`,
    });
    if (out === null) return fail("tutor_unavailable", "We couldn't write an explanation just now. Try again in a minute.");
    const live = await load(userId, questionId);
    if (live === null) return fail("not_found", "question not found");
    if (live.keyVersion !== item.keyVersion) return fail("conflict", "This question's answer changed. Reload the question and try again.");
    return ok({ explanation: out.result.explanation, caveat: item.keyStatus === "verified" ? null : item.keyStatus === "proposed" ? UNVERIFIED_LINE : NO_VERIFIED_ANSWER_CAVEAT });
  }

  return { view, submit, explain };
}

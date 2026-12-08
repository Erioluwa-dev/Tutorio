import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  customType,
  date,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  real,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import type { AnswerType, CodeFiles, CodeLanguage, CompareRule, GenerationContext, KeyStatus, MarkingScheme, MasteryEvent as CoreMasteryEvent, Rubric, SessionState, StudyNoteContent, VerificationTier, VisualSpec, WorkingRecord } from "@tutorio/core";

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });
const createdAt = () => ts("created_at").notNull().defaultNow();

// ---------- enums (values mirror the string unions in @tutorio/core) ----------
export const answerTypeEnum = pgEnum("answer_type", ["multiple_choice", "exact_value", "free_text", "code"]);
export const codeLanguageEnum = pgEnum("code_language", ["python", "c", "sql", "javascript"]);
export const sessionStatusEnum = pgEnum("session_status", [
  "CREATED", "DIAGNOSTIC", "TEACHING", "PRACTICE", "FEEDBACK", "RETEACH",
  "PREREQUISITE_CHECK", "TRANSFER", "MASTERY_UPDATE", "NEXT_ACTION", "COMPLETED", "PAUSED",
]);
export const masteryStateEnum = pgEnum("mastery_state", [
  "UNKNOWN", "INTRODUCED", "DEVELOPING", "PROFICIENT", "MASTERED", "REGRESSED",
]);
export const outcomeEnum = pgEnum("attempt_outcome", ["correct", "partially_correct", "incorrect", "insufficient_evidence"]);
export const confidenceEnum = pgEnum("confidence_level", ["low", "medium", "high"]);
export const gradedByEnum = pgEnum("graded_by", ["deterministic", "llm"]);
export const errorTypeEnum = pgEnum("error_type", [
  "conceptual", "procedural", "interpretation", "careless", "syntax_format", "unknown",
]);
export const misconceptionStatusEnum = pgEnum("misconception_status", ["active", "resolved"]);
export const agentRunStatusEnum = pgEnum("agent_run_status", ["succeeded", "failed", "invalid_output", "timed_out"]);
export const verificationTierEnum = pgEnum("verification_tier", ["computed", "grounded", "model_agreed", "unverified"]);
export const entailmentReviewStatusEnum = pgEnum("entailment_review_status", ["pending", "accepted", "rejected"]);
export const questionReportReasonEnum = pgEnum("question_report_reason", ["wrong_answer", "unclear", "typo", "other"]);
export const contentReportKindEnum = pgEnum("content_report_kind", ["teaching", "feedback", "tutor", "notes"]);
export const contentReportReasonEnum = pgEnum("content_report_reason", ["incorrect", "unclear", "other"]);
/** Shared by student reports and automatic flags: `open` waits for a person, the other two record their decision. */
export const questionReviewStatusEnum = pgEnum("question_review_status", ["open", "reviewed", "dismissed"]);
/** D-10 key status (E-006); values mirror `KEY_STATUSES` in @tutorio/core. Null on a question means "not under D-10". */
export const keyStatusEnum = pgEnum("key_status", ["unkeyed", "proposed", "verified", "disputed"]);
/** Where an attempt was made (D-18). Only `session` attempts have a session. */
export const attemptModeEnum = pgEnum("attempt_mode", ["session", "past_paper", "mock", "assignment_guided", "assignment_help"]);

// ---------- auth (Better Auth core schema) ----------
export const user = pgTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").notNull().default(false),
  image: text("image"),
  createdAt: createdAt(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

export const session = pgTable("session", {
  id: text("id").primaryKey(),
  expiresAt: ts("expires_at").notNull(),
  token: text("token").notNull().unique(),
  createdAt: createdAt(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
  ipAddress: text("ip_address"),
  userAgent: text("user_agent"),
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
});

export const account = pgTable("account", {
  id: text("id").primaryKey(),
  accountId: text("account_id").notNull(),
  providerId: text("provider_id").notNull(),
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  accessToken: text("access_token"),
  refreshToken: text("refresh_token"),
  idToken: text("id_token"),
  accessTokenExpiresAt: ts("access_token_expires_at"),
  refreshTokenExpiresAt: ts("refresh_token_expires_at"),
  scope: text("scope"),
  password: text("password"),
  createdAt: createdAt(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

export const verification = pgTable("verification", {
  id: text("id").primaryKey(),
  identifier: text("identifier").notNull(),
  value: text("value").notNull(),
  expiresAt: ts("expires_at").notNull(),
  createdAt: createdAt(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

// Our own profile data lives apart from `user` so Better Auth owns that table's shape.
export const userProfile = pgTable(
  "user_profile",
  {
    userId: text("user_id").primaryKey().references(() => user.id, { onDelete: "cascade" }),
    preferences: jsonb("preferences").$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
    /** How hard the agents think (A-004, D-39); values mirror `THINKING_LEVELS` in @tutorio/ai. Read only on the server. */
    thinkingLevel: text("thinking_level").notNull().default("auto"),
    createdAt: createdAt(),
  },
  (t) => [check("user_profile_thinking_level_ck", sql`${t.thinkingLevel} in ('low', 'auto', 'high')`)],
);

// ---------- curriculum (shared, seeded) ----------
export const curriculum = pgTable(
  "curriculum",
  {
    id: text("id").primaryKey(),
    slug: text("slug").notNull().unique(),
    title: text("title").notNull(),
    version: text("version").notNull(),
    status: text("status").notNull(),
    /** Who triggered generation (null for authored seeds). Attempts are metered separately. */
    createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
    /**
     * Set only on a student's private overlay curriculum (D-42): it holds their accepted class-drop topics and no one
     * else may see it. Every listing, count and queue over curricula must leave rows with an owner out.
     */
    ownerUserId: text("owner_user_id").references(() => user.id, { onDelete: "cascade" }),
    /** Request context of a generated course; null for authored seeds. */
    generation: jsonb("generation").$type<GenerationContext>(),
    createdAt: createdAt(),
  },
  (t) => [index("curriculum_created_by_idx").on(t.createdBy, t.createdAt), index("curriculum_owner_idx").on(t.ownerUserId)],
);

/** Reserved before model work, including builds that later fail or are refused. */
export const courseGenerationAttempt = pgTable(
  "course_generation_attempt",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (t) => [index("course_generation_attempt_user_created_idx").on(t.userId, t.createdAt)],
);

/** Request keys (as typed, and as canonicalized by the planner) that resolve to a generated course. */
export const curriculumAlias = pgTable("curriculum_alias", {
  key: text("key").primaryKey(),
  curriculumId: text("curriculum_id")
    .notNull()
    .references(() => curriculum.id, { onDelete: "cascade" }),
});

export const concept = pgTable(
  "concept",
  {
    id: text("id").primaryKey(),
    curriculumId: text("curriculum_id").notNull().references(() => curriculum.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text("description").notNull(),
    difficulty: integer("difficulty").notNull(),
    // Curriculum order drives "next concept" decisions, so it must survive storage.
    position: integer("position").notNull(),
  },
  (t) => [index("concept_curriculum_idx").on(t.curriculumId)],
);

export const conceptPrerequisite = pgTable(
  "concept_prerequisite",
  {
    conceptId: text("concept_id").notNull().references(() => concept.id, { onDelete: "cascade" }),
    prerequisiteId: text("prerequisite_id").notNull().references(() => concept.id, { onDelete: "cascade" }),
    position: integer("position").notNull(),
  },
  (t) => [primaryKey({ columns: [t.conceptId, t.prerequisiteId] })],
);

export interface QuestionOptionJson {
  id: string;
  text: string;
}

export const question = pgTable(
  "question",
  {
    id: text("id").primaryKey(),
    curriculumId: text("curriculum_id").notNull().references(() => curriculum.id, { onDelete: "cascade" }),
    // jsonb array: a question may span several concepts; integrity is checked by core's validateCurriculum.
    conceptIds: jsonb("concept_ids").$type<string[]>().notNull(),
    variantGroup: text("variant_group").notNull(),
    difficulty: integer("difficulty").notNull(),
    answerType: answerTypeEnum("answer_type").$type<AnswerType>().notNull(),
    prompt: text("prompt").notNull(),
    options: jsonb("options").$type<QuestionOptionJson[]>(),
    expectedAnswer: text("expected_answer"),
    rubric: jsonb("rubric").$type<Rubric>(),
    authoredHints: jsonb("authored_hints").$type<string[]>(),
    isTransfer: boolean("is_transfer").notNull(),
    source: text("source").notNull().default("authored"),
    verificationTier: verificationTierEnum("verification_tier").$type<VerificationTier>().notNull().default("unverified"),
    templateId: text("template_id").references(() => questionTemplate.id, { onDelete: "set null" }),
    params: jsonb("params").$type<Record<string, unknown>>(),
    grading: jsonb("grading").$type<CompareRule>(),
    // Code answers only (E-018): the language the program is written in, its stdin, and its virtual files.
    language: codeLanguageEnum("language").$type<CodeLanguage>().notNull().default("python"),
    codeInput: text("code_input"),
    codeFiles: jsonb("code_files").$type<CodeFiles>(),
    position: integer("position").notNull(),
    // D-10 key status (E-006), written only by `recomputeKeyStatus` from `question_key_evidence` and open reports.
    keyStatus: keyStatusEnum("key_status").$type<KeyStatus>(),
    /** Bumped whenever (status, key) changes; re-grading (E-009) compares against it. */
    keyVersion: integer("key_version").notNull().default(0),
    /** The `KeyRule` that decided the current status. */
    keyRule: text("key_rule"),
    keyUpdatedAt: ts("key_updated_at"),
    /** The resolved marking scheme carries point weights omitted from the evaluator rubric. */
    keyMarking: jsonb("key_marking").$type<MarkingScheme>(),
  },
  (t) => [
    index("question_curriculum_idx").on(t.curriculumId),
    index("question_variant_idx").on(t.variantGroup),
    index("question_template_idx").on(t.templateId),
    index("question_key_status_idx").on(t.keyStatus).where(sql`${t.keyStatus} IS NOT NULL`),
  ],
);

export const misconceptionType = pgTable(
  "misconception_type",
  {
    id: text("id").primaryKey(),
    conceptId: text("concept_id").notNull().references(() => concept.id, { onDelete: "cascade" }),
    description: text("description").notNull(),
    indicators: jsonb("indicators").$type<string[]>().notNull(),
    position: integer("position").notNull(),
  },
  (t) => [index("misconception_concept_idx").on(t.conceptId)],
);

// ---------- student data ----------
export const course = pgTable(
  "course",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    curriculumId: text("curriculum_id").notNull().references(() => curriculum.id),
    selfReportedConfidence: confidenceEnum("self_reported_confidence"),
    level: text("level"),
    targetDate: ts("target_date"),
    status: text("status").notNull().default("active"),
    createdAt: createdAt(),
  },
  (t) => [index("course_user_idx").on(t.userId)],
);

export const learningSession = pgTable(
  "learning_session",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    courseId: text("course_id").notNull().references(() => course.id, { onDelete: "cascade" }),
    targetConceptId: text("target_concept_id").notNull().references(() => concept.id),
    state: sessionStatusEnum("state").notNull(),
    // Core SessionState fields other than status (concept_id, streak, paused_from, feedback).
    sessionData: jsonb("session_data").$type<Omit<SessionState, "status">>().notNull(),
    // Optimistic concurrency token: every state write must present the version it read.
    version: integer("version").notNull().default(0),
    startedAt: ts("started_at").notNull().defaultNow(),
    completedAt: ts("completed_at"),
  },
  (t) => [index("session_user_idx").on(t.userId, t.courseId)],
);

export const attempt = pgTable(
  "attempt",
  {
    id: text("id").primaryKey(),
    // Null for attempts made outside a session (past papers, mocks, assignments; D-18). The check below ties it to `mode`.
    sessionId: text("session_id").references(() => learningSession.id, { onDelete: "cascade" }),
    questionId: text("question_id").notNull().references(() => question.id),
    // Denormalised so every attempt query can filter by user without a join.
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    conceptId: text("concept_id").notNull().references(() => concept.id),
    response: text("response").notNull(),
    selfReportedConfidence: confidenceEnum("self_reported_confidence"),
    maxHintLevel: integer("max_hint_level").notNull().default(0),
    outcome: outcomeEnum("outcome").notNull(),
    reasoningQuality: text("reasoning_quality"),
    // The student's shown working and a verdict per line (T-010); null when none was given.
    working: jsonb("working").$type<WorkingRecord>(),
    gradedBy: gradedByEnum("graded_by").notNull(),
    createdAt: createdAt(),
    mode: attemptModeEnum("mode").notNull().default("session"),
    /** Set by re-grading (E-009) when a corrected key changes the outcome; `outcome` itself is never edited. */
    regradedOutcome: outcomeEnum("regraded_outcome"),
    regradedAt: ts("regraded_at"),
    /** The question was retired: the attempt never counts again. */
    voidedAt: ts("voided_at"),
  },
  (t) => [
    index("attempt_user_concept_idx").on(t.userId, t.conceptId, t.createdAt),
    index("attempt_session_idx").on(t.sessionId),
    index("attempt_question_idx").on(t.questionId, t.createdAt),
    check("attempt_session_mode", sql`(${t.mode} = 'session') = (${t.sessionId} IS NOT NULL)`),
  ],
);

export const hintEvent = pgTable(
  "hint_event",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    sessionId: text("session_id").notNull().references(() => learningSession.id, { onDelete: "cascade" }),
    questionId: text("question_id").notNull().references(() => question.id),
    // Null until the answer is submitted (hints precede the attempt).
    attemptId: text("attempt_id").references(() => attempt.id, { onDelete: "set null" }),
    level: integer("level").notNull(),
    content: text("content").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("hint_session_question_idx").on(t.sessionId, t.questionId)],
);

export const errorDiagnosis = pgTable("error_diagnosis", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  attemptId: text("attempt_id").notNull().references(() => attempt.id, { onDelete: "cascade" }),
  errorType: errorTypeEnum("error_type").notNull(),
  misconceptionTypeId: text("misconception_type_id").references(() => misconceptionType.id),
  explanation: text("explanation").notNull(),
  confidence: real("confidence").notNull(),
});

export const studentMisconception = pgTable(
  "student_misconception",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    misconceptionTypeId: text("misconception_type_id").notNull().references(() => misconceptionType.id),
    status: misconceptionStatusEnum("status").notNull().default("active"),
    evidenceCount: integer("evidence_count").notNull().default(1),
    // Times the tutor chat noticed this mistake (R-011). Soft evidence: shown and fed to teaching, never graded.
    chatSignalCount: integer("chat_signal_count").notNull().default(0),
    firstSeenAt: ts("first_seen_at").notNull().defaultNow(),
    resolvedAt: ts("resolved_at"),
  },
  (t) => [uniqueIndex("student_misconception_uq").on(t.userId, t.misconceptionTypeId)],
);

export const masteryRecord = pgTable(
  "mastery_record",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    conceptId: text("concept_id").notNull().references(() => concept.id),
    state: masteryStateEnum("state").notNull().default("UNKNOWN"),
    evidenceCount: integer("evidence_count").notNull().default(0),
    lastEvaluatedAt: ts("last_evaluated_at"),
    nextReviewAt: ts("next_review_at"),
    // Stored regression marker: set when state becomes REGRESSED, cleared on recovery.
    regressedAt: ts("regressed_at"),
  },
  (t) => [uniqueIndex("mastery_record_user_concept_uq").on(t.userId, t.conceptId)],
);

export const masteryEvent = pgTable(
  "mastery_event",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    conceptId: text("concept_id").notNull().references(() => concept.id),
    fromState: masteryStateEnum("from_state").notNull(),
    toState: masteryStateEnum("to_state").notNull(),
    rule: text("rule").notNull(),
    evidenceAttemptIds: jsonb("evidence_attempt_ids").$type<CoreMasteryEvent["evidence_attempt_ids"]>().notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("mastery_event_user_concept_idx").on(t.userId, t.conceptId, t.createdAt)],
);

export const learningRecommendation = pgTable(
  "learning_recommendation",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    sessionId: text("session_id").references(() => learningSession.id, { onDelete: "set null" }),
    conceptId: text("concept_id").notNull().references(() => concept.id),
    action: text("action").notNull(),
    reason: text("reason").notNull(),
    priority: integer("priority").notNull().default(0),
    createdAt: createdAt(),
    acceptedAt: ts("accepted_at"),
  },
  (t) => [index("recommendation_user_idx").on(t.userId, t.createdAt)],
);


export const agentRun = pgTable(
  "agent_run",
  {
    id: text("id").primaryKey(),
    // Nullable: runs may happen outside a session (e.g. content tooling) and survive session deletion.
    sessionId: text("session_id").references(() => learningSession.id, { onDelete: "set null" }),
    userId: text("user_id").references(() => user.id, { onDelete: "cascade" }),
    traceId: text("trace_id").notNull(),
    role: text("role").notNull(),
    tier: text("tier").notNull(),
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    status: agentRunStatusEnum("status").notNull(),
    inputReference: text("input_reference"),
    output: jsonb("output"),
    confidence: real("confidence"),
    latencyMs: integer("latency_ms"),
    tokensIn: integer("tokens_in"),
    tokensOut: integer("tokens_out"),
    costEstimate: real("cost_estimate"),
    createdAt: createdAt(),
  },
  (t) => [index("agent_run_session_idx").on(t.sessionId), index("agent_run_trace_idx").on(t.traceId)],
);

export const questionTemplate = pgTable("question_template", {
  id: text("id").primaryKey(),
  codeHash: text("code_hash").notNull().unique(),
  /** Canonical approved template body this row was hashed from. */
  body: jsonb("body").$type<Record<string, unknown>>().notNull(),
  /** pending | confirmed (machine checks + independent solve) | reviewed (human sign-off) | retired (do not use). */
  status: text("status").notNull().default("pending"),
  approvedBy: text("approved_by").references(() => user.id, { onDelete: "set null" }),
  createdAt: createdAt(),
});

export const formula = pgTable(
  "formula",
  {
    id: text("id").primaryKey(),
    subject: text("subject").notNull(),
    expression: text("expression").notNull(),
    units: text("units"),
    constants: jsonb("constants").$type<Record<string, number>>(),
    createdAt: createdAt(),
  },
  (t) => [index("formula_subject_idx").on(t.subject)],
);

export const factCard = pgTable(
  "fact_card",
  {
    id: text("id").primaryKey(),
    syllabusCode: text("syllabus_code").notNull(),
    subject: text("subject").notNull(),
    text: text("text").notNull(),
    version: text("version").notNull().default("1"),
    createdAt: createdAt(),
  },
  (t) => [index("fact_card_syllabus_idx").on(t.syllabusCode)],
);

/** Teacher queue: does this question's key follow from its cited fact card? */
export const entailmentReview = pgTable(
  "entailment_review",
  {
    id: text("id").primaryKey(),
    factCardId: text("fact_card_id")
      .notNull()
      .references(() => factCard.id, { onDelete: "cascade" }),
    questionId: text("question_id")
      .notNull()
      .references(() => question.id, { onDelete: "cascade" }),
    status: entailmentReviewStatusEnum("status").notNull().default("pending"),
    reviewer: text("reviewer"),
    note: text("note"),
    createdAt: createdAt(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("entailment_review_pair_uq").on(t.factCardId, t.questionId),
    index("entailment_review_status_idx").on(t.status),
    index("entailment_review_card_idx").on(t.factCardId),
  ],
);

/** Course-specific notes (E-012), with one unscoped, source-free legacy note per student and concept. */
export const studyNote = pgTable(
  "study_note",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    courseId: text("course_id").references(() => course.id, { onDelete: "cascade" }),
    conceptId: text("concept_id").notNull().references(() => concept.id, { onDelete: "cascade" }),
    content: jsonb("content").$type<StudyNoteContent>().notNull(),
    visual: jsonb("visual").$type<VisualSpec>(),
    groundedHash: text("grounded_hash").notNull(),
    model: text("model"),
    traceId: text("trace_id"),
    buildOrder: bigint("build_order", { mode: "number" }).notNull().default(0),
    createdAt: createdAt(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("study_note_user_concept_uq").on(t.userId, t.conceptId).where(sql`${t.courseId} is null`),
    uniqueIndex("study_note_user_course_concept_uq").on(t.userId, t.courseId, t.conceptId),
    index("study_note_user_idx").on(t.userId),
  ],
);

/**
 * A student's report that a question looks wrong (Q-003). One open report per student and question, so a repeat
 * is a no-op rather than a way to inflate the count; once a reviewer has decided it the student may report again.
 * `note` is free text shown only to admins.
 */
export const questionReport = pgTable(
  "question_report",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    questionId: text("question_id").notNull().references(() => question.id, { onDelete: "cascade" }),
    sessionId: text("session_id").references(() => learningSession.id, { onDelete: "set null" }),
    reason: questionReportReasonEnum("reason").notNull(),
    note: text("note"),
    status: questionReviewStatusEnum("status").notNull().default("open"),
    reviewer: text("reviewer"),
    createdAt: createdAt(),
    reviewedAt: ts("reviewed_at"),
  },
  (t) => [
    uniqueIndex("question_report_user_question_open_uq").on(t.userId, t.questionId).where(sql`${t.status} = 'open'`),
    index("question_report_status_idx").on(t.status, t.createdAt),
    index("question_report_question_idx").on(t.questionId),
    index("question_report_user_created_idx").on(t.userId, t.createdAt),
  ],
);

/**
 * A student's report that teaching text, feedback, a tutor reply or a study note contains a mistake (E-014).
 * Questions have their own table above. `targetKey` names what was reported (set by the learning service, for
 * example `notes:<noteId>`), so there is one open report per student and target and a repeat is a no-op. Once a
 * reviewer has decided it the student may report the same thing again. `excerpt` is the part the student is
 * reporting (for a tutor reply, the reply itself, since replies are not stored); `excerpt` and `note` are
 * untrusted free text shown only to admins, as plain text. A report never reaches a model.
 */
export const contentReport = pgTable(
  "content_report",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    kind: contentReportKindEnum("kind").notNull(),
    targetKey: text("target_key").notNull(),
    sessionId: text("session_id").references(() => learningSession.id, { onDelete: "set null" }),
    conceptId: text("concept_id").references(() => concept.id, { onDelete: "set null" }),
    noteId: text("note_id").references(() => studyNote.id, { onDelete: "set null" }),
    excerpt: text("excerpt"),
    reason: contentReportReasonEnum("reason").notNull(),
    note: text("note"),
    status: questionReviewStatusEnum("status").notNull().default("open"),
    reviewer: text("reviewer"),
    createdAt: createdAt(),
    reviewedAt: ts("reviewed_at"),
  },
  (t) => [
    uniqueIndex("content_report_user_target_open_uq").on(t.userId, t.targetKey).where(sql`${t.status} = 'open'`),
    index("content_report_status_idx").on(t.status, t.createdAt),
    index("content_report_user_created_idx").on(t.userId, t.createdAt),
  ],
);

/**
 * A question an admin has taken out of service (wrong key, unclear, etc.). Selection never serves it again.
 * Past attempts are untouched and mastery is not recomputed; voiding them is a separate, later step.
 */
export const retiredQuestion = pgTable("retired_question", {
  questionId: text("question_id").primaryKey().references(() => question.id, { onDelete: "cascade" }),
  retiredBy: text("retired_by").notNull(),
  retiredAt: ts("retired_at").notNull().defaultNow(),
});

/** Questions whose outcomes look anomalous (Q-003), computed by `flagQuestions` in core. */
export const questionFlag = pgTable(
  "question_flag",
  {
    questionId: text("question_id").notNull().references(() => question.id, { onDelete: "cascade" }),
    reason: text("reason").notNull(),
    status: questionReviewStatusEnum("status").notNull().default("open"),
    details: jsonb("details").$type<Record<string, unknown>>().notNull(),
    reviewer: text("reviewer"),
    flaggedAt: createdAt(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.questionId, t.reason] }), index("question_flag_status_idx").on(t.status, t.flaggedAt)],
);

// ---------- uploaded materials (T-005) ----------
/** Photo quota reservations survive provider failures and never contain image or transcript data. */
export const workingPhotoAttempt = pgTable(
  "working_photo_attempt",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (t) => [index("working_photo_attempt_user_created_idx").on(t.userId, t.createdAt)],
);

export const materialStatusEnum = pgEnum("material_status", ["processing", "ready", "failed"]);
/** What a file is for (E-003). Values mirror `MATERIAL_KINDS` in @tutorio/core. */
export const materialKindEnum = pgEnum("material_kind", ["syllabus", "notes", "past_paper", "mark_scheme", "assignment", "timetable", "other"]);

/** `processing` until every file of the drop is ready or failed, then `ready` (CD-004 analyses ready drops). */
export const classDropStatusEnum = pgEnum("class_drop_status", ["processing", "ready"]);

/**
 * One class's worth of pictures and pasted notes that a student drops into a module (D-40). Private to the student.
 * Its files are `material_upload` rows with `dropId` set; deleting a drop goes through the service so the stored files go too.
 */
export const classDrop = pgTable(
  "class_drop",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    moduleId: text("module_id").notNull().references(() => module.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    /** The day the class was taught (a calendar date, no time zone). */
    takenOn: date("taught_on", { mode: "string" }).notNull(),
    status: classDropStatusEnum("status").notNull().default("processing"),
    createdAt: createdAt(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
    /** When code last finished analysing the drop (CD-004); null until then, so the page can tell "not yet" from "found nothing". */
    analysedAt: ts("analysed_at"),
    /** When extend-the-map mode last looked at this drop (CD-008); set once, so a drop grows the map at most once. */
    mapExtendedAt: ts("map_extended_at"),
  },
  (t) => [index("class_drop_user_module_idx").on(t.userId, t.moduleId, t.takenOn)],
);

/** Postgres full-text vector. Only ever filled by a generated column, so there is no JS-side value. */
const tsvector = customType<{ data: string }>({ dataType: () => "tsvector" });

/**
 * A file a student uploaded, to a topic course or to a university module (exactly one of `courseId` and `moduleId`;
 * the check constraint enforces it). The bytes live in the object store under `storageKey`, never in the database. */
export const materialUpload = pgTable(
  "material_upload",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    courseId: text("course_id").references(() => course.id, { onDelete: "cascade" }),
    moduleId: text("module_id").references(() => module.id, { onDelete: "cascade" }),
    /** What the student says it is. Existing T-005 uploads were study materials, so they are `notes`. */
    kind: materialKindEnum("kind").notNull().default("notes"),
    /** Display name only (control characters stripped, length capped); never used as a path. */
    fileName: text("file_name").notNull(),
    /** Sniffed from the bytes, not taken from the client: one of the allowlisted mime types. */
    mimeType: text("mime_type").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    storageKey: text("storage_key").notNull(),
    status: materialStatusEnum("status").notNull().default("processing"),
    /** Why an upload failed (`unreadable`, `no_text`, `ai_unavailable`, ...) or a notice on a ready one (`truncated`); the screen maps codes to messages. */
    noteCode: text("note_code"),
    /** `text` (read from the file) or `ai` (transcribed by a model through the gateway). */
    extraction: text("extraction"),
    chunkCount: integer("chunk_count").notNull().default(0),
    /** Chunks linked to at least one concept. */
    mappedChunkCount: integer("mapped_chunk_count").notNull().default(0),
    /** The class drop this file belongs to, if any. The foreign key is only a safety net: the service deletes the stored files first. */
    dropId: text("drop_id").references(() => classDrop.id, { onDelete: "cascade" }),
    /** Order within the drop, starting at 0. */
    dropPosition: integer("drop_position"),
    /** sha256 (hex) of the stored picture bytes, set for pictures added to a drop so an identical one is skipped. */
    contentHash: text("content_hash"),
    createdAt: createdAt(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    index("material_upload_drop_idx").on(t.dropId, t.dropPosition),
    index("material_upload_user_hash_idx").on(t.userId, t.moduleId, t.contentHash),
    index("material_upload_user_course_idx").on(t.userId, t.courseId, t.createdAt),
    index("material_upload_user_module_idx").on(t.userId, t.moduleId, t.createdAt),
    check("material_upload_one_owner", sql`num_nonnulls(${t.courseId}, ${t.moduleId}) = 1`),
  ],
);

/**
 * One row per accepted upload attempt, kept after the upload is deleted so deleting files cannot reset the daily cap
 * (each upload can cost a model call). Holds no file name or content; goes with the account.
 */
export const materialUploadLog = pgTable(
  "material_upload_log",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    sizeBytes: integer("size_bytes").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("material_upload_log_user_idx").on(t.userId, t.createdAt)],
);

/**
 * One row per custom module created (CD-008), kept after the module is deleted so deleting and recreating cannot
 * reset the daily cap (each module can cost planner calls). Holds no title or code; goes with the account.
 */
export const customModuleLog = pgTable(
  "custom_module_log",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (t) => [index("custom_module_log_user_idx").on(t.userId, t.createdAt)],
);

/** Where a passage came from: a text layer, a model reading an image (exact words), or a model's description of a figure (D-41). */
export const materialChunkOriginEnum = pgEnum("material_chunk_origin", ["text", "transcribed", "ai_described"]);
export type MaterialChunkOrigin = (typeof materialChunkOriginEnum.enumValues)[number];

/** A passage of extracted text. `userId` and the owner (`courseId` or `moduleId`, exactly one) are repeated here so every search can be scoped without a join. */
export const materialChunk = pgTable(
  "material_chunk",
  {
    id: text("id").primaryKey(),
    uploadId: text("upload_id").notNull().references(() => materialUpload.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    courseId: text("course_id").references(() => course.id, { onDelete: "cascade" }),
    moduleId: text("module_id").references(() => module.id, { onDelete: "cascade" }),
    position: integer("position").notNull(),
    text: text("text").notNull(),
    origin: materialChunkOriginEnum("origin").notNull().default("text"),
    search: tsvector("search").generatedAlwaysAs(sql`to_tsvector('english', "text")`),
  },
  (t) => [
    index("material_chunk_upload_idx").on(t.uploadId, t.position),
    index("material_chunk_owner_idx").on(t.userId, t.courseId),
    index("material_chunk_module_idx").on(t.userId, t.moduleId),
    check("material_chunk_one_owner", sql`num_nonnulls(${t.courseId}, ${t.moduleId}) = 1`),
    index("material_chunk_search_idx").using("gin", t.search),
  ],
);

/** Which curriculum concepts a chunk is about (model-suggested, validated against the course's concept list). */
export const materialChunkConcept = pgTable(
  "material_chunk_concept",
  {
    chunkId: text("chunk_id").notNull().references(() => materialChunk.id, { onDelete: "cascade" }),
    conceptId: text("concept_id").notNull().references(() => concept.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.chunkId, t.conceptId] }), index("material_chunk_concept_concept_idx").on(t.userId, t.conceptId)],
);

/** What a class drop covers (`covered`) and what it takes for granted (`assumed`), worked out by code (CD-004, D-40). */
export const classDropConceptRoleEnum = pgEnum("class_drop_concept_role", ["covered", "assumed"]);
export const classDropTopicStatusEnum = pgEnum("class_drop_topic_status", ["proposed", "accepted", "dismissed"]);

/** One row per concept a drop covers or assumes. `chunkCount` is how many of the drop's passages map to it (0 for assumed). */
export const classDropConcept = pgTable(
  "class_drop_concept",
  {
    dropId: text("drop_id").notNull().references(() => classDrop.id, { onDelete: "cascade" }),
    conceptId: text("concept_id").notNull().references(() => concept.id, { onDelete: "cascade" }),
    role: classDropConceptRoleEnum("role").notNull(),
    chunkCount: integer("chunk_count").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.dropId, t.conceptId] })],
);

/** A candidate extra topic found in a drop's unmatched passages. Only the student's own; accepting is the student's choice. */
export const classDropTopic = pgTable(
  "class_drop_topic",
  {
    id: text("id").primaryKey(),
    dropId: text("drop_id").notNull().references(() => classDrop.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text("description").notNull(),
    status: classDropTopicStatusEnum("status").notNull().default("proposed"),
    /** The private concept an accepted topic became (D-42). It outlives the drop's deletion: the concept is the student's learning record. */
    conceptId: text("concept_id").references(() => concept.id, { onDelete: "set null" }),
    /** When the student accepted it; the daily cap counts these. */
    acceptedAt: ts("accepted_at"),
    createdAt: createdAt(),
  },
  (t) => [index("class_drop_topic_drop_idx").on(t.dropId, t.userId)],
);

/** The passages a topic was found in. */
export const classDropTopicChunk = pgTable(
  "class_drop_topic_chunk",
  {
    topicId: text("topic_id").notNull().references(() => classDropTopic.id, { onDelete: "cascade" }),
    chunkId: text("chunk_id").notNull().references(() => materialChunk.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.topicId, t.chunkId] })],
);

// ---------- university modules (E-002) ----------
export const moduleSemesterEnum = pgEnum("module_semester", ["first", "second"]);
export const moduleKindEnum = pgEnum("module_kind", ["compulsory", "elective"]);

/**
 * A university course (for example UNILAG LAG-CSC103): a container bigger than one topic. Keyed by institution and
 * code, because the same code at another university is a different course. `units` and `kind` are null until
 * confirmed. `topics` is the course outline as written; `domain` is a hint such as `math` or `programming`.
 */
export const module = pgTable(
  "module",
  {
    id: text("id").primaryKey(),
    institution: text("institution").notNull(),
    programme: text("programme").notNull(),
    level: integer("level").notNull(),
    semester: moduleSemesterEnum("semester").notNull(),
    code: text("code").notNull(),
    title: text("title").notNull(),
    units: integer("units"),
    kind: moduleKindEnum("kind"),
    topics: jsonb("topics").$type<string[]>().notNull(),
    domain: text("domain").notNull(),
    /** Set for a student's own module (CD-008): visible to that student only. Null for the shared catalogue. */
    ownerUserId: text("owner_user_id").references(() => user.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (t) => [
    // Two partial indexes, so a student's custom code never blocks the catalogue or another student.
    uniqueIndex("module_institution_code_uq").on(t.institution, t.code).where(sql`${t.ownerUserId} is null`),
    uniqueIndex("module_owner_institution_code_uq").on(t.ownerUserId, t.institution, t.code).where(sql`${t.ownerUserId} is not null`),
    index("module_listing_idx").on(t.institution, t.level, t.semester),
  ],
);

/** A student's semester: the modules they are taking. One row per student and module. */
export const moduleEnrolment = pgTable(
  "module_enrolment",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    moduleId: text("module_id").notNull().references(() => module.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("module_enrolment_user_module_uq").on(t.userId, t.moduleId)],
);

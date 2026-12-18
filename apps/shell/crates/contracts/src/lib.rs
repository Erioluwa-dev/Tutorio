//! Shared types for Tutorio Shell. Every other crate builds against this one, so the engine side
//! (engine, store, verify, tools) and the agent side (acp, claude, shell) can be written in
//! parallel. Changes here are additive only: add fields or variants, never rename or remove.
//!
//! The split of responsibilities (D-38 in `docs/02_SYSTEM_ARCHITECTURE.md`):
//! - the agent CLI writes content (outlines, lessons, exercises, exams) and judges rubric criteria;
//! - code verifies generated content, computes grades from verdicts, and owns mastery and the
//!   next action. An agent never sets mastery.

use std::future::Future;
use std::path::PathBuf;
use std::pin::Pin;

use serde::{Deserialize, Serialize};
use time::OffsetDateTime;
use uuid::Uuid;

pub mod exe;

pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

// ───────────────────────── ids ─────────────────────────

macro_rules! id_type {
    ($($name:ident),*) => {$(
        #[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
        #[serde(transparent)]
        pub struct $name(pub Uuid);
        impl $name {
            pub fn new() -> Self { Self(Uuid::new_v4()) }
        }
        impl Default for $name {
            fn default() -> Self { Self::new() }
        }
        impl std::fmt::Display for $name {
            fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result { self.0.fmt(f) }
        }
    )*};
}
id_type!(
    CourseId, ConceptId, LessonId, ExerciseId, ExamId, AttemptId, EventId
);

// ───────────────────────── courses ─────────────────────────

/// What the learner asked for. `topic` and `goal` are untrusted free text.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct CourseRequest {
    pub topic: String,
    pub goal: String,
    pub level: Level,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Level {
    Beginner,
    Intermediate,
    Advanced,
}

/// An agent-written course: an ordered concept map. Concepts list prerequisites by id; the
/// outline must be a DAG ending in the target concept(s) (checked by `verify::check_outline`).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Course {
    pub id: CourseId,
    pub request: CourseRequest,
    pub title: String,
    pub summary: String,
    pub concepts: Vec<Concept>,
    pub created_at: OffsetDateTime,
    /// Which agent wrote it, e.g. "claude" or "codex". Display only.
    pub author: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Concept {
    pub id: ConceptId,
    pub title: String,
    pub description: String,
    pub prerequisites: Vec<ConceptId>,
    /// Common misconceptions the agent expects, used to name diagnoses consistently.
    pub misconceptions: Vec<String>,
}

/// A full explanation for one concept. Markdown; code blocks fenced with a language.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Lesson {
    pub id: LessonId,
    pub concept: ConceptId,
    pub title: String,
    pub body_markdown: String,
    /// True when written as a re-teach aimed at a recorded misconception.
    pub reteach_of: Option<String>,
    pub created_at: OffsetDateTime,
}

// ───────────────────────── exercises and exams ─────────────────────────

/// A fixed allowlist, so an agent can never choose the command that runs on the learner's
/// machine. The agent picks the language that suits the course; `verify` rejects a task whose
/// toolchain is not installed. No package installs: standard library and built-in test runners only.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Language {
    /// `python3 -m unittest discover`
    Python,
    /// `bun test`
    TypeScript,
    /// `bun test`
    JavaScript,
    /// `cargo test --offline` on a generated crate with no dependencies.
    Rust,
    /// `go test ./...` on a module with no dependencies.
    Go,
}

/// A file relative to the exercise root. Paths must be relative, normalised, and must not
/// contain `..` (checked by `verify`).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct SourceFile {
    pub path: String,
    pub content: String,
}

/// A coding task. Never shown to the learner until it passes verification:
/// reference passes the hidden tests, starter fails them, and an independent solver passes them.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct CodeTask {
    pub language: Language,
    pub prompt_markdown: String,
    pub starter: Vec<SourceFile>,
    /// Never shown to the learner and never given to the solver.
    pub reference: Vec<SourceFile>,
    /// Never shown to the learner before submission.
    pub hidden_tests: Vec<SourceFile>,
    /// Optional rubric for code quality (naming, structure) judged after tests pass.
    pub rubric: Option<Rubric>,
}

/// A question answered in prose (design trade-offs, "why is this coupled?"), graded by rubric.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct WrittenTask {
    pub prompt_markdown: String,
    pub rubric: Rubric,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Task {
    Code(CodeTask),
    Written(WrittenTask),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ExerciseRole {
    Practice,
    /// A new situation for the same concept; required before PROFICIENT.
    Transfer,
    /// Spaced review item.
    Review,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Exercise {
    pub id: ExerciseId,
    pub concept: ConceptId,
    pub role: ExerciseRole,
    pub title: String,
    pub task: Task,
    /// Up to three hints, weakest first. Must not contain the answer.
    pub hints: Vec<String>,
    pub verification: Verification,
    pub created_at: OffsetDateTime,
}

/// An exam over a course: several items, graded in exam mode (no hints, no partial credit
/// rounding up). Each item is verified like an exercise.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Exam {
    pub id: ExamId,
    pub course: CourseId,
    pub title: String,
    pub items: Vec<ExamItem>,
    pub time_limit_minutes: Option<u32>,
    pub created_at: OffsetDateTime,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ExamItem {
    pub concept: ConceptId,
    pub title: String,
    pub task: Task,
    pub points: u32,
    pub verification: Verification,
}

/// The record of how generated content was checked. Only `Passed` content is shown.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum Verification {
    Passed {
        checks: Vec<CheckRecord>,
    },
    Failed {
        checks: Vec<CheckRecord>,
        reason: String,
    },
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct CheckRecord {
    pub check: CheckKind,
    pub ok: bool,
    pub detail: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CheckKind {
    /// Paths, sizes, hints free of the answer, rubric well-formed.
    Structure,
    ReferencePasses,
    StarterFails,
    /// A different agent solved it without seeing the reference, and its solution passed.
    IndependentSolve,
    /// Written tasks: a different agent confirmed the rubric is answerable and unambiguous.
    RubricReview,
}

// ───────────────────────── grading ─────────────────────────

/// Mirrors `packages/core/src/rubric.ts`: an agent judges each criterion; code computes the grade.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Rubric {
    pub criteria: Vec<RubricCriterion>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct RubricCriterion {
    pub id: String,
    pub description: String,
    /// Must be met for any credit.
    pub essential: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CriterionVerdict {
    Met,
    PartlyMet,
    NotMet,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct CriterionJudgement {
    pub criterion: String,
    pub verdict: CriterionVerdict,
    pub evidence: String,
}

/// What the grading agent sends with `grade_submission`. `confidence` below the engine's
/// threshold makes the outcome `InsufficientEvidence`, which does not move mastery.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct RubricJudgement {
    pub judgements: Vec<CriterionJudgement>,
    pub confidence: f32,
    pub feedback_markdown: String,
    pub misconception: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum GradingMode {
    Learning,
    Exam,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Outcome {
    Correct,
    PartiallyCorrect,
    Incorrect,
    InsufficientEvidence,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct TestRun {
    pub passed: u32,
    pub failed: u32,
    pub timed_out: bool,
    /// Truncated combined output.
    pub output: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum AttemptTarget {
    Exercise { id: ExerciseId },
    ExamItem { exam: ExamId, index: usize },
}

/// A submission snapshotted when the learner pressed submit, waiting to be graded. Logged as
/// `EventBody::SubmissionMade` so a restart does not lose it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Submission {
    pub target: AttemptTarget,
    pub concept: ConceptId,
    /// The rubric the agent must judge, if the task has one.
    pub rubric: Option<Rubric>,
    pub is_code: bool,
    pub mode: GradingMode,
    pub hints_used: u8,
    pub tests: Option<TestRun>,
    pub submitted_at: OffsetDateTime,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Attempt {
    pub id: AttemptId,
    pub target: AttemptTarget,
    pub concept: ConceptId,
    pub mode: GradingMode,
    pub submitted_at: OffsetDateTime,
    /// Highest hint level used before submitting (0 = none). Independence for review needs <= 1.
    pub hints_used: u8,
    pub tests: Option<TestRun>,
    pub judgement: Option<RubricJudgement>,
    /// Computed by the engine, never by an agent.
    pub outcome: Outcome,
}

// ───────────────────────── mastery and next action ─────────────────────────

/// Same states as `packages/core/src/mastery.ts`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum MasteryState {
    Unknown,
    Introduced,
    Developing,
    Proficient,
    Mastered,
    Regressed,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ConceptState {
    pub concept: ConceptId,
    pub state: MasteryState,
    pub next_review_at: Option<OffsetDateTime>,
    pub open_misconceptions: Vec<String>,
    /// Plain-language reason for the state, e.g. "2 correct practice, transfer not yet tried".
    pub evidence: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct LearnerState {
    pub course: CourseId,
    pub concepts: Vec<ConceptState>,
}

/// Decided by `engine`, never by an agent. The agent is told what to do next and does it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum NextAction {
    Teach {
        concept: ConceptId,
    },
    Reteach {
        concept: ConceptId,
        misconception: String,
    },
    Practice {
        concept: ConceptId,
    },
    Transfer {
        concept: ConceptId,
    },
    Review {
        concept: ConceptId,
    },
    /// Every concept is at least PROFICIENT.
    Exam {
        course: CourseId,
    },
    Complete,
}

// ───────────────────────── events (append-only log) ─────────────────────────

/// Every state change is an immutable event; derived state is rebuilt from the log.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Event {
    pub id: EventId,
    pub at: OffsetDateTime,
    pub body: EventBody,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum EventBody {
    CourseCreated {
        course: Box<Course>,
    },
    LessonWritten {
        lesson: Box<Lesson>,
    },
    ExerciseCreated {
        exercise: Box<Exercise>,
    },
    ExerciseRejected {
        concept: ConceptId,
        reason: String,
    },
    ExamCreated {
        exam: Box<Exam>,
    },
    HintShown {
        exercise: ExerciseId,
        level: u8,
    },
    /// The learner submitted work; it waits for `grade_submission`. A later submission for the
    /// same target replaces it, and an `AttemptGraded` for the target clears it.
    SubmissionMade {
        submission: Box<Submission>,
    },
    AttemptGraded {
        attempt: Box<Attempt>,
    },
    MisconceptionRecorded {
        concept: ConceptId,
        misconception: String,
    },
    MisconceptionResolved {
        concept: ConceptId,
        misconception: String,
    },
}

// ───────────────────────── read API for the TUI ─────────────────────────

/// What the shell reads to draw progress screens. Implemented by `store`.
pub trait LearnerView: Send + Sync {
    fn courses(&self) -> Result<Vec<Course>, ContractError>;
    fn course(&self, id: CourseId) -> Result<Option<Course>, ContractError>;
    fn learner_state(&self, id: CourseId) -> Result<LearnerState, ContractError>;
    fn next_action(&self, id: CourseId) -> Result<NextAction, ContractError>;
    fn lessons(&self, concept: ConceptId) -> Result<Vec<Lesson>, ContractError>;
    fn exercises(&self, concept: ConceptId) -> Result<Vec<Exercise>, ContractError>;
    fn exams(&self, course: CourseId) -> Result<Vec<Exam>, ContractError>;
    fn attempts(&self, concept: ConceptId) -> Result<Vec<Attempt>, ContractError>;
}

#[derive(Debug)]
pub enum ContractError {
    NotFound(String),
    Invalid(String),
    Io(String),
}

impl std::fmt::Display for ContractError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            ContractError::NotFound(s) => write!(f, "not found: {s}"),
            ContractError::Invalid(s) => write!(f, "invalid: {s}"),
            ContractError::Io(s) => write!(f, "io: {s}"),
        }
    }
}

impl std::error::Error for ContractError {}

// ───────────────────────── agents ─────────────────────────

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AgentKind {
    /// Claude Code CLI over stream-json (crate `claude`).
    Claude,
    /// Any ACP agent over stdio (crate `acp`): codex-acp, `opencode acp`, `gemini --experimental-acp`.
    Codex,
    OpenCode,
    Gemini,
    /// Scripted, offline, spends nothing. For the TUI without any CLI and for tests.
    Demo,
}

/// How to start a tutor session. The agent gets only the MCP server at `mcp`, no shell or file
/// tools of its own.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct DriverConfig {
    pub kind: AgentKind,
    /// Program and args override; None uses the kind's default.
    pub program: Option<String>,
    pub args: Vec<String>,
    pub model: Option<String>,
    pub system_prompt: String,
    /// The agent's working directory: an empty per-session directory, never the learner's repo.
    pub cwd: PathBuf,
    pub mcp: McpEndpoint,
    /// Extra environment variables. Values may be `env:NAME` to read from the parent env.
    pub env: Vec<(String, String)>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct McpEndpoint {
    pub name: String,
    /// Streamable HTTP on 127.0.0.1.
    pub url: String,
    /// Sent as `Authorization: Bearer <token>` so other local processes cannot call the tools.
    pub bearer_token: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum AgentEvent {
    Started {
        session_id: String,
    },
    Text {
        delta: String,
    },
    Thought {
        delta: String,
    },
    ToolCall {
        id: String,
        title: String,
        status: ToolStatus,
    },
    TurnEnded {
        stop_reason: String,
        cost_usd: Option<f64>,
    },
    Failed {
        message: String,
    },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ToolStatus {
    Pending,
    Running,
    Completed,
    Failed,
}

/// One live tutor conversation. Events arrive on the receiver given at start.
pub trait AgentSession: Send {
    fn send(&mut self, text: String) -> Result<(), ContractError>;
    fn cancel(&mut self) -> Result<(), ContractError>;
    fn shutdown(&mut self);
}

/// Starts sessions of one kind. Implemented by `claude::ClaudeDriver`, `acp::AcpDriver` and the
/// shell's demo driver.
pub trait AgentDriver: Send + Sync {
    fn kind(&self) -> AgentKind;
    fn start(
        &self,
        config: DriverConfig,
        events: tokio::sync::mpsc::UnboundedSender<AgentEvent>,
    ) -> Result<Box<dyn AgentSession>, ContractError>;
}

/// A one-shot, tool-less request to a different agent, used for independent verification.
/// The prompt never contains the reference solution. The reply is plain text; for code tasks
/// the solver is asked to answer with one fenced block per file, headed by its path.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct SolveRequest {
    pub prompt: String,
    pub timeout_secs: u64,
}

pub trait Solver: Send + Sync {
    fn kind(&self) -> AgentKind;
    fn solve(&self, req: SolveRequest) -> BoxFuture<'_, Result<String, ContractError>>;
}

// ───────────────────────── UI bridge (tools → shell) ─────────────────────────

/// What the tool server tells the shell. Sent on an unbounded channel the shell drains.
#[derive(Debug)]
pub enum ToUi {
    CourseReady {
        course: CourseId,
    },
    LessonReady {
        lesson: LessonId,
    },
    /// The exercise's starter files were written to `workspace`; the learner edits them there.
    ExerciseReady {
        exercise: ExerciseId,
        workspace: PathBuf,
    },
    ExamReady {
        exam: ExamId,
        workspace: PathBuf,
    },
    /// Generated content failed verification; the agent was told and may retry.
    Rejected {
        what: String,
        reason: String,
    },
    /// A submission was snapshotted and its hidden tests ran. The shell then tells the agent to
    /// review it and call `grade_submission`.
    Submitted {
        target: AttemptTarget,
        tests: Option<TestRun>,
    },
    Graded {
        attempt: AttemptId,
    },
    Hint {
        exercise: ExerciseId,
        level: u8,
        text: String,
    },
    /// The agent is waiting for the learner. The tool call stays open until `reply` is answered.
    Ask {
        question: String,
        options: Vec<String>,
        reply: tokio::sync::oneshot::Sender<String>,
    },
}

/// Shell → tool server, e.g. when the learner presses "submit" in the TUI.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum FromUi {
    Submit { target: AttemptTarget },
    RequestHint { exercise: ExerciseId },
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn next_action_round_trips_as_tagged_json() {
        let a = NextAction::Practice {
            concept: ConceptId::new(),
        };
        let s = serde_json::to_string(&a).unwrap_or_default();
        assert!(s.contains("\"kind\":\"practice\""));
        let back: Result<NextAction, _> = serde_json::from_str(&s);
        assert_eq!(back.ok(), Some(a));
    }

    #[test]
    fn mastery_state_matches_ts_names() {
        let s = serde_json::to_string(&MasteryState::Proficient).unwrap_or_default();
        assert_eq!(s, "\"PROFICIENT\"");
    }
}

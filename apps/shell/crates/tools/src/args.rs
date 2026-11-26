//! Tool argument types. They mirror the `contracts` shapes the agent may author, with JSON
//! schemas for the MCP tool listing. Ids travel as UUID strings. Conversion to contract types
//! happens here so handlers work with validated values.

use contracts::{
    AttemptTarget, CodeTask, ConceptId, CriterionJudgement, CriterionVerdict, ExamId, ExerciseId,
    ExerciseRole, Language, Level, Rubric, RubricCriterion, RubricJudgement, SourceFile, Task,
    WrittenTask,
};
use rmcp::schemars;
use serde::Deserialize;
use uuid::Uuid;

pub(crate) fn parse_uuid(s: &str, what: &str) -> Result<Uuid, String> {
    Uuid::parse_str(s.trim()).map_err(|_| {
        format!("`{what}` must be the UUID string returned by an earlier tool call, got `{s}`")
    })
}

pub(crate) fn concept_id(s: &str) -> Result<ConceptId, String> {
    parse_uuid(s, "concept_id").map(ConceptId)
}

pub(crate) fn exercise_id(s: &str) -> Result<ExerciseId, String> {
    parse_uuid(s, "exercise_id").map(ExerciseId)
}

pub(crate) fn exam_id(s: &str) -> Result<ExamId, String> {
    parse_uuid(s, "exam_id").map(ExamId)
}

#[derive(Deserialize, schemars::JsonSchema, Clone, Copy)]
#[serde(rename_all = "snake_case")]
pub(crate) enum LevelArg {
    Beginner,
    Intermediate,
    Advanced,
}

impl From<LevelArg> for Level {
    fn from(l: LevelArg) -> Self {
        match l {
            LevelArg::Beginner => Level::Beginner,
            LevelArg::Intermediate => Level::Intermediate,
            LevelArg::Advanced => Level::Advanced,
        }
    }
}

#[derive(Deserialize, schemars::JsonSchema, Clone, Copy)]
#[serde(rename_all = "snake_case")]
pub(crate) enum LanguageArg {
    Python,
    Typescript,
    Javascript,
    Rust,
    Go,
}

impl From<LanguageArg> for Language {
    fn from(l: LanguageArg) -> Self {
        match l {
            LanguageArg::Python => Language::Python,
            LanguageArg::Typescript => Language::TypeScript,
            LanguageArg::Javascript => Language::JavaScript,
            LanguageArg::Rust => Language::Rust,
            LanguageArg::Go => Language::Go,
        }
    }
}

#[derive(Deserialize, schemars::JsonSchema, Clone, Copy)]
#[serde(rename_all = "snake_case")]
pub(crate) enum RoleArg {
    Practice,
    Transfer,
    Review,
}

impl From<RoleArg> for ExerciseRole {
    fn from(r: RoleArg) -> Self {
        match r {
            RoleArg::Practice => ExerciseRole::Practice,
            RoleArg::Transfer => ExerciseRole::Transfer,
            RoleArg::Review => ExerciseRole::Review,
        }
    }
}

#[derive(Deserialize, schemars::JsonSchema)]
pub(crate) struct ConceptArg {
    /// Short identifier for this concept, unique within the outline (e.g. "loops"). Used only to
    /// write prerequisites; the server returns the real concept ids.
    pub key: String,
    pub title: String,
    /// What the learner will be able to do after this concept.
    pub description: String,
    /// Keys of the concepts that must come first.
    #[serde(default)]
    pub prerequisites: Vec<String>,
    /// Common misconceptions you expect, worded as the learner would hold them.
    #[serde(default)]
    pub misconceptions: Vec<String>,
}

#[derive(Deserialize, schemars::JsonSchema)]
pub(crate) struct CreateCourseOutlineArgs {
    /// What the learner asked to study.
    pub topic: String,
    /// What they want to be able to do.
    pub goal: String,
    pub level: LevelArg,
    pub title: String,
    pub summary: String,
    /// 2 to 12 concepts forming a prerequisite DAG (no cycles).
    pub concepts: Vec<ConceptArg>,
}

#[derive(Deserialize, schemars::JsonSchema)]
pub(crate) struct WriteLessonArgs {
    pub concept_id: String,
    pub title: String,
    /// The full lesson in Markdown. Fence code blocks with a language.
    pub body_markdown: String,
    /// Set when this lesson re-teaches an open misconception: the exact text from
    /// `next_action`/`get_learner_state`.
    #[serde(default)]
    pub reteach_of: Option<String>,
}

#[derive(Deserialize, schemars::JsonSchema)]
pub(crate) struct FileArg {
    /// Relative path with `/` separators; no `..`, no leading `/`.
    pub path: String,
    pub content: String,
}

impl From<FileArg> for SourceFile {
    fn from(f: FileArg) -> Self {
        SourceFile {
            path: f.path,
            content: f.content,
        }
    }
}

#[derive(Deserialize, schemars::JsonSchema)]
pub(crate) struct CriterionArg {
    /// Unique within the rubric.
    pub id: String,
    pub description: String,
    /// Essential criteria must be met for any credit. At least one is required.
    #[serde(default)]
    pub essential: bool,
}

#[derive(Deserialize, schemars::JsonSchema)]
pub(crate) struct RubricArg {
    pub criteria: Vec<CriterionArg>,
}

impl From<RubricArg> for Rubric {
    fn from(r: RubricArg) -> Self {
        Rubric {
            criteria: r
                .criteria
                .into_iter()
                .map(|c| RubricCriterion {
                    id: c.id,
                    description: c.description,
                    essential: c.essential,
                })
                .collect(),
        }
    }
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub(crate) enum TaskArg {
    /// A coding task verified by running tests.
    Code {
        language: LanguageArg,
        /// The task as the learner reads it. Say exactly what to implement and the names to use.
        prompt_markdown: String,
        /// Files the learner starts from. They must compile/run but leave the work undone, so
        /// the hidden tests fail on them.
        starter: Vec<FileArg>,
        /// A complete solution, never shown to the learner or to the independent solver. Same
        /// paths as the starter for files it replaces.
        reference: Vec<FileArg>,
        /// Test files the learner never sees until after submitting. Python: a file named
        /// `test_*.py` (unittest, top level). TypeScript/JavaScript: `*.test.ts` using
        /// `bun:test`. Rust: `tests/*.rs` using the crate `task` (a generated library crate;
        /// provide `src/lib.rs`, no Cargo.toml). Go: `*_test.go` in `package task` (module
        /// generated; no go.mod). Standard library only; no package installs.
        hidden_tests: Vec<FileArg>,
        /// Optional rubric for code quality, judged only after the tests pass.
        #[serde(default)]
        rubric: Option<RubricArg>,
    },
    /// A question answered in prose, graded by rubric. The learner writes in `answer.md`.
    Written {
        prompt_markdown: String,
        rubric: RubricArg,
    },
}

impl From<TaskArg> for Task {
    fn from(t: TaskArg) -> Self {
        match t {
            TaskArg::Code {
                language,
                prompt_markdown,
                starter,
                reference,
                hidden_tests,
                rubric,
            } => Task::Code(CodeTask {
                language: language.into(),
                prompt_markdown,
                starter: starter.into_iter().map(Into::into).collect(),
                reference: reference.into_iter().map(Into::into).collect(),
                hidden_tests: hidden_tests.into_iter().map(Into::into).collect(),
                rubric: rubric.map(Into::into),
            }),
            TaskArg::Written {
                prompt_markdown,
                rubric,
            } => Task::Written(WrittenTask {
                prompt_markdown,
                rubric: rubric.into(),
            }),
        }
    }
}

#[derive(Deserialize, schemars::JsonSchema)]
pub(crate) struct CreateExerciseArgs {
    pub concept_id: String,
    /// `practice` builds the skill, `transfer` applies the same idea in a new situation (required
    /// before proficiency), `review` is a short spaced check.
    pub role: RoleArg,
    pub title: String,
    pub task: TaskArg,
    /// Up to three hints, weakest first. They must nudge, never contain the solution or quote
    /// the tests.
    #[serde(default)]
    pub hints: Vec<String>,
}

#[derive(Deserialize, schemars::JsonSchema)]
pub(crate) struct ExamItemArg {
    pub concept_id: String,
    pub title: String,
    pub task: TaskArg,
    /// Points the item is worth (positive).
    pub points: u32,
}

#[derive(Deserialize, schemars::JsonSchema)]
pub(crate) struct CreateExamArgs {
    pub course_id: String,
    pub title: String,
    #[serde(default)]
    pub time_limit_minutes: Option<u32>,
    /// 1 to 20 items. Every item is verified like an exercise; none is created unless all pass.
    pub items: Vec<ExamItemArg>,
}

#[derive(Deserialize, schemars::JsonSchema)]
pub(crate) struct CourseArg {
    /// Omit to list every course.
    #[serde(default)]
    pub course_id: Option<String>,
}

#[derive(Deserialize, schemars::JsonSchema)]
pub(crate) struct RequiredCourseArg {
    pub course_id: String,
}

#[derive(Deserialize, schemars::JsonSchema)]
pub(crate) struct ReadWorkspaceArgs {
    /// Read the workspace of this exercise...
    #[serde(default)]
    pub exercise_id: Option<String>,
    /// ...or of one exam item (with `index`, 0-based).
    #[serde(default)]
    pub exam_id: Option<String>,
    #[serde(default)]
    pub index: Option<usize>,
}

#[derive(Deserialize, schemars::JsonSchema)]
pub(crate) struct MisconceptionArgs {
    pub concept_id: String,
    /// Worded as the learner holds it, e.g. "thinks assignment copies the list".
    pub misconception: String,
}

#[derive(Deserialize, schemars::JsonSchema, Clone)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub(crate) enum TargetArg {
    Exercise {
        id: String,
    },
    /// `index` is 0-based.
    ExamItem {
        exam: String,
        index: usize,
    },
}

impl TargetArg {
    pub(crate) fn parse(&self) -> Result<AttemptTarget, String> {
        match self {
            TargetArg::Exercise { id } => Ok(AttemptTarget::Exercise {
                id: exercise_id(id)?,
            }),
            TargetArg::ExamItem { exam, index } => Ok(AttemptTarget::ExamItem {
                exam: parse_uuid(exam, "exam").map(ExamId)?,
                index: *index,
            }),
        }
    }
}

#[derive(Deserialize, schemars::JsonSchema, Clone, Copy)]
#[serde(rename_all = "snake_case")]
pub(crate) enum VerdictArg {
    Met,
    PartlyMet,
    NotMet,
}

#[derive(Deserialize, schemars::JsonSchema)]
pub(crate) struct JudgementItemArg {
    /// A criterion id from the task's rubric.
    pub criterion: String,
    pub verdict: VerdictArg,
    /// What in the learner's work supports the verdict.
    pub evidence: String,
}

#[derive(Deserialize, schemars::JsonSchema)]
pub(crate) struct JudgementArg {
    /// One entry per rubric criterion (not needed for a code task without a rubric, or when its
    /// tests fail). You judge criteria; the grade is computed from your verdicts.
    #[serde(default)]
    pub judgements: Vec<JudgementItemArg>,
    /// How sure you are, 0 to 1. Below 0.6 the attempt is recorded but does not move mastery.
    pub confidence: f32,
    /// Feedback for the learner in Markdown.
    pub feedback_markdown: String,
    /// If the work reveals a specific misconception, name it (it is recorded for the concept).
    #[serde(default)]
    pub misconception: Option<String>,
}

impl From<JudgementArg> for RubricJudgement {
    fn from(j: JudgementArg) -> Self {
        RubricJudgement {
            judgements: j
                .judgements
                .into_iter()
                .map(|i| CriterionJudgement {
                    criterion: i.criterion,
                    verdict: match i.verdict {
                        VerdictArg::Met => CriterionVerdict::Met,
                        VerdictArg::PartlyMet => CriterionVerdict::PartlyMet,
                        VerdictArg::NotMet => CriterionVerdict::NotMet,
                    },
                    evidence: i.evidence,
                })
                .collect(),
            confidence: j.confidence,
            feedback_markdown: j.feedback_markdown,
            misconception: j
                .misconception
                .map(|m| m.trim().to_string())
                .filter(|m| !m.is_empty()),
        }
    }
}

#[derive(Deserialize, schemars::JsonSchema)]
pub(crate) struct GradeSubmissionArgs {
    pub target: TargetArg,
    pub judgement: JudgementArg,
}

#[derive(Deserialize, schemars::JsonSchema)]
pub(crate) struct AskLearnerArgs {
    pub question: String,
    /// Suggested answers; the learner may also type their own. May be empty.
    #[serde(default)]
    pub options: Vec<String>,
}

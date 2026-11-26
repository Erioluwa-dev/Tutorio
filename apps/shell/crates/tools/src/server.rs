//! The MCP tool surface. The agent gets these tools and nothing else: no shell, no file access,
//! no way to set mastery or pass a grade.

use std::sync::Arc;

use rmcp::handler::server::router::tool::ToolRouter;
use rmcp::handler::server::wrapper::Parameters;
use rmcp::model::{CallToolResult, Implementation, ServerCapabilities, ServerConfig};
use rmcp::{ErrorData as McpError, ServerHandler, tool, tool_handler, tool_router};

use crate::args::{
    AskLearnerArgs, CourseArg, CreateCourseOutlineArgs, CreateExamArgs, CreateExerciseArgs,
    GradeSubmissionArgs, MisconceptionArgs, ReadWorkspaceArgs, RequiredCourseArg, WriteLessonArgs,
};
use crate::logic;
use crate::state::{Shared, respond};

#[derive(Clone)]
pub(crate) struct Tutor {
    shared: Arc<Shared>,
    tool_router: ToolRouter<Self>,
}

impl Tutor {
    pub(crate) fn new(shared: Arc<Shared>) -> Self {
        Self {
            shared,
            tool_router: Self::tool_router(),
        }
    }
}

const INSTRUCTIONS: &str = "You are the tutor in Tutorio, teaching one learner. You write content (outlines, lessons, exercises, exams) and judge rubric criteria; code verifies your content, computes grades, owns mastery and decides the next step. Start a session with get_learner_state (no arguments lists courses), then follow `next_action` instructions. Content you create is verified before the learner sees it; if a tool reports a rejection, fix exactly what it names and call it again. You cannot edit the learner's files or set mastery.";

#[tool_router]
impl Tutor {
    #[tool(
        description = "Read the learner's progress. With no arguments, lists all courses (ids, titles). With course_id, returns the course outline, each concept's mastery state, evidence summary, open misconceptions, lesson/exercise counts, and what to do next.",
        annotations(read_only_hint = true)
    )]
    async fn get_learner_state(
        &self,
        Parameters(a): Parameters<CourseArg>,
    ) -> Result<CallToolResult, McpError> {
        respond(logic::get_learner_state(&self.shared, a))
    }

    #[tool(
        description = "Ask what to do next in a course. The next action (teach, reteach, practice, transfer, review, exam, complete) is decided by code from the learner's evidence, not by you. Returns the action and a one-line instruction, and tells you when the right move is to wait for the learner.",
        annotations(read_only_hint = true)
    )]
    async fn next_action(
        &self,
        Parameters(a): Parameters<RequiredCourseArg>,
    ) -> Result<CallToolResult, McpError> {
        respond(logic::next_action(&self.shared, a))
    }

    #[tool(
        description = "Create a course from the learner's request: 2 to 12 concepts with unique titles, prerequisites by key, forming a DAG. Returns the course_id and a concept_id for each key. Rejected with the reasons if the outline is malformed."
    )]
    async fn create_course_outline(
        &self,
        Parameters(a): Parameters<CreateCourseOutlineArgs>,
    ) -> Result<CallToolResult, McpError> {
        respond(logic::create_course_outline(&self.shared, a))
    }

    #[tool(
        description = "Save a lesson for a concept and show it to the learner. Markdown; fence code with a language. When re-teaching, set reteach_of to the open misconception's exact text."
    )]
    async fn write_lesson(
        &self,
        Parameters(a): Parameters<WriteLessonArgs>,
    ) -> Result<CallToolResult, McpError> {
        respond(logic::write_lesson(&self.shared, a))
    }

    #[tool(
        description = "Create an exercise for a concept. It is verified before the learner sees it: for code tasks the reference solution must pass the hidden tests, the starter must fail them, and a different agent must solve it from the prompt and starter alone; for written tasks the rubric is reviewed. Verification can take a minute or more. On rejection the result names the failed check; fix it and call again. Languages: python (unittest), typescript/javascript (bun test), rust (cargo test, crate `task`), go (go test, module `task`); standard library only."
    )]
    async fn create_exercise(
        &self,
        Parameters(a): Parameters<CreateExerciseArgs>,
    ) -> Result<CallToolResult, McpError> {
        respond(logic::create_exercise(&self.shared, a).await)
    }

    #[tool(
        description = "Create an exam over a course. Every item is verified like an exercise and none is created unless all pass. Exams are graded stricter, with no hints. Written items get an answer.md for the learner. Item indexes are 0-based."
    )]
    async fn create_exam(
        &self,
        Parameters(a): Parameters<CreateExamArgs>,
    ) -> Result<CallToolResult, McpError> {
        respond(logic::create_exam(&self.shared, a).await)
    }

    #[tool(
        description = "Read the learner's current files for one exercise (exercise_id) or one exam item (exam_id and 0-based index). Read-only. Includes the hidden test results of a pending submission, if any.",
        annotations(read_only_hint = true)
    )]
    async fn read_workspace(
        &self,
        Parameters(a): Parameters<ReadWorkspaceArgs>,
    ) -> Result<CallToolResult, McpError> {
        respond(logic::read_workspace(&self.shared, a).await)
    }

    #[tool(
        description = "Record a specific misconception the learner showed about a concept, worded as they hold it. It makes the next action a re-teach for that concept."
    )]
    async fn record_misconception(
        &self,
        Parameters(a): Parameters<MisconceptionArgs>,
    ) -> Result<CallToolResult, McpError> {
        respond(logic::record_misconception(&self.shared, a))
    }

    #[tool(
        description = "Mark a recorded misconception as resolved once the learner no longer shows it. Use the exact recorded text."
    )]
    async fn resolve_misconception(
        &self,
        Parameters(a): Parameters<MisconceptionArgs>,
    ) -> Result<CallToolResult, McpError> {
        respond(logic::resolve_misconception(&self.shared, a))
    }

    #[tool(
        description = "Grade a submission the learner has made (the shell tells you when). You supply per-criterion verdicts (met, partly_met, not_met) with evidence, a confidence from 0 to 1, and feedback; you do not supply a grade. Code is computed from the hidden test results plus your verdicts: failing tests are always incorrect. Low confidence records the attempt without moving mastery. Returns the computed outcome and the concept's new mastery."
    )]
    async fn grade_submission(
        &self,
        Parameters(a): Parameters<GradeSubmissionArgs>,
    ) -> Result<CallToolResult, McpError> {
        respond(logic::grade_submission(&self.shared, a))
    }

    #[tool(
        description = "Ask the learner a question and wait for their answer (there is no timeout; the call returns when they reply). Use it sparingly: for what to study next or when you need a decision only they can make."
    )]
    async fn ask_learner(
        &self,
        Parameters(a): Parameters<AskLearnerArgs>,
    ) -> Result<CallToolResult, McpError> {
        respond(logic::ask_learner(&self.shared, a).await)
    }
}

#[tool_handler(router = self.tool_router)]
impl ServerHandler for Tutor {
    fn get_info(&self) -> ServerConfig {
        ServerConfig::new(ServerCapabilities::builder().enable_tools().build())
            .with_server_info(Implementation::new("tutorio", env!("CARGO_PKG_VERSION")))
            .with_instructions(INSTRUCTIONS)
    }
}

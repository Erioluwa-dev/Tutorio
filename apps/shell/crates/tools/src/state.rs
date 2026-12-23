use std::path::PathBuf;
use std::sync::Arc;

use contracts::{AgentKind, AttemptTarget, Event, EventBody, ExamId, ExerciseId, Solver, ToUi};
use rmcp::ErrorData as McpError;
use rmcp::model::{CallToolResult, ContentBlock};
use serde_json::Value;
use store::Store;
use tokio::sync::mpsc::UnboundedSender;
use verify::VerifyOptions;

/// A tool failure. `User` is something the agent can fix and retry (bad arguments, unknown id,
/// rejected content); it is returned as an MCP tool error with an actionable message.
/// `Internal` is the server's fault (disk, database).
#[derive(Debug)]
pub(crate) enum ToolError {
    User(String),
    Internal(String),
}

impl From<String> for ToolError {
    fn from(s: String) -> Self {
        ToolError::User(s)
    }
}

impl From<&str> for ToolError {
    fn from(s: &str) -> Self {
        ToolError::User(s.to_string())
    }
}

pub(crate) type ToolResult = Result<Value, ToolError>;

pub(crate) fn user<T>(msg: impl Into<String>) -> Result<T, ToolError> {
    Err(ToolError::User(msg.into()))
}

/// Tool results are JSON text. A user error is a tool-level error result (`isError`), which the
/// agent sees and can act on; only server faults become protocol errors.
pub(crate) fn respond(r: ToolResult) -> Result<CallToolResult, McpError> {
    match r {
        Ok(v) => {
            let text = serde_json::to_string_pretty(&v)
                .map_err(|e| McpError::internal_error(e.to_string(), None))?;
            Ok(CallToolResult::success(vec![ContentBlock::text(text)]))
        }
        Err(ToolError::User(msg)) => Ok(CallToolResult::error(vec![ContentBlock::text(msg)])),
        Err(ToolError::Internal(msg)) => Err(McpError::internal_error(msg, None)),
    }
}

/// A submission waiting for `grade_submission`. Kept in the store's event log, so it survives
/// a restart.
pub(crate) type Pending = contracts::Submission;

pub(crate) fn target_key(t: &AttemptTarget) -> String {
    match t {
        AttemptTarget::Exercise { id } => format!("exercise:{id}"),
        AttemptTarget::ExamItem { exam, index } => format!("exam:{exam}:{index}"),
    }
}

pub(crate) struct Shared {
    pub store: Arc<Store>,
    pub workspaces: PathBuf,
    pub solvers: Vec<Arc<dyn Solver>>,
    pub author: AgentKind,
    pub verify: VerifyOptions,
    pub to_ui: UnboundedSender<ToUi>,
}

impl Shared {
    pub(crate) fn new(
        store: Arc<Store>,
        workspaces: PathBuf,
        solvers: Vec<Arc<dyn Solver>>,
        author: AgentKind,
        verify: VerifyOptions,
        to_ui: UnboundedSender<ToUi>,
    ) -> Self {
        Self {
            store,
            workspaces,
            solvers,
            author,
            verify,
            to_ui,
        }
    }

    /// Logs the submission; it replaces any ungraded one for the same target.
    pub(crate) fn put_pending(&self, p: Pending) -> Result<(), ToolError> {
        self.append(EventBody::SubmissionMade {
            submission: Box::new(p),
        })
        .map(|_| ())
    }

    pub(crate) fn pending(&self, t: &AttemptTarget) -> Option<Pending> {
        self.store.pending_submission(t)
    }

    pub(crate) fn all_pending(&self) -> Vec<Pending> {
        self.store.pending_submissions()
    }

    pub(crate) fn append(&self, body: EventBody) -> Result<Event, ToolError> {
        self.store
            .append(body)
            .map_err(|e| ToolError::Internal(format!("could not save: {e}")))
    }

    /// Sends to the shell. A closed channel means the shell is gone, which the agent cannot fix.
    pub(crate) fn ui(&self, msg: ToUi) -> Result<(), ToolError> {
        self.to_ui
            .send(msg)
            .map_err(|_| ToolError::Internal("the tutor shell is no longer listening".to_string()))
    }

    pub(crate) fn exercise_dir(&self, id: ExerciseId) -> PathBuf {
        self.workspaces.join(id.to_string())
    }

    pub(crate) fn exam_item_dir(&self, exam: ExamId, index: usize) -> PathBuf {
        self.workspaces
            .join(exam.to_string())
            .join(format!("item-{index}"))
    }
}

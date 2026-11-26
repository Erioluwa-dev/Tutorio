use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use contracts::{
    AgentKind, AttemptTarget, ConceptId, Event, EventBody, ExamId, ExerciseId, GradingMode, Rubric,
    Solver, TestRun, ToUi,
};
use rmcp::ErrorData as McpError;
use rmcp::model::{CallToolResult, ContentBlock};
use serde_json::Value;
use store::Store;
use time::OffsetDateTime;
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

/// A submission snapshotted when the learner pressed submit, waiting for `grade_submission`.
#[derive(Clone, Debug)]
pub(crate) struct Pending {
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
    pending: Mutex<HashMap<String, Pending>>,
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
            pending: Mutex::new(HashMap::new()),
        }
    }

    fn pending_lock(&self) -> MutexGuard<'_, HashMap<String, Pending>> {
        // Entries are plain data replaced whole, so a poisoned lock holds nothing half-written.
        self.pending.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub(crate) fn put_pending(&self, p: Pending) {
        self.pending_lock().insert(target_key(&p.target), p);
    }

    pub(crate) fn pending(&self, t: &AttemptTarget) -> Option<Pending> {
        self.pending_lock().get(&target_key(t)).cloned()
    }

    pub(crate) fn take_pending(&self, t: &AttemptTarget) -> Option<Pending> {
        self.pending_lock().remove(&target_key(t))
    }

    pub(crate) fn all_pending(&self) -> Vec<Pending> {
        let mut v: Vec<Pending> = self.pending_lock().values().cloned().collect();
        v.sort_by_key(|p| p.submitted_at);
        v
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

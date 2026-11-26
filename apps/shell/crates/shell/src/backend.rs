//! Everything the shell needs from the engine side, behind one trait.
//!
//! The types below mirror, field for field, what crate `tools` will export
//! (`ToolServerConfig`, `ToolServer`, `start`). Integration is a swap in `backend_for`:
//!
//! ```ignore
//! struct RealBackend;
//! impl Backend for RealBackend {
//!     fn start(&self, cfg: ToolServerConfig, to_ui: UnboundedSender<ToUi>) -> BoxFuture<'_, anyhow::Result<ToolServer>> {
//!         Box::pin(async move {
//!             let s = tools::start(tools::ToolServerConfig { data_dir: cfg.data_dir, solvers: cfg.solvers, author: cfg.author }, to_ui).await?;
//!             Ok(ToolServer { endpoint: s.endpoint, view: s.view, from_ui: s.from_ui })
//!         })
//!     }
//!     fn demo_driver(&self) -> Option<Arc<dyn AgentDriver>> { None }
//! }
//! ```
//!
//! (or replace the local structs with `pub use tools::{ToolServer, ToolServerConfig};`).

use std::path::PathBuf;
use std::sync::Arc;

use contracts::{
    AgentDriver, AgentKind, BoxFuture, FromUi, LearnerView, McpEndpoint, Solver, ToUi,
};
use tokio::sync::mpsc::UnboundedSender;

use crate::fake::FakeBackend;

// The fake backend has nothing to verify, so it ignores these; the real tool server reads them.
#[allow(dead_code)]
pub struct ToolServerConfig {
    pub data_dir: PathBuf,
    /// Solvers for independent verification: agents other than the author.
    pub solvers: Vec<Arc<dyn Solver>>,
    pub author: AgentKind,
}

pub struct ToolServer {
    pub endpoint: McpEndpoint,
    pub view: Arc<dyn LearnerView>,
    pub from_ui: UnboundedSender<FromUi>,
}

pub trait Backend: Send + Sync {
    /// Start the tool server. `to_ui` receives what the agent's tools tell the learner.
    fn start(
        &self,
        cfg: ToolServerConfig,
        to_ui: UnboundedSender<ToUi>,
    ) -> BoxFuture<'_, anyhow::Result<ToolServer>>;

    /// The scripted driver for `AgentKind::Demo`; it plays against this backend's own state.
    fn demo_driver(&self) -> Option<Arc<dyn AgentDriver>>;
}

/// The one place that picks a backend. Today every kind runs on the in-memory fake; at
/// integration, return the real tool-server backend here for everything except `Demo`.
pub fn backend_for(_kind: AgentKind) -> Arc<dyn Backend> {
    Arc::new(FakeBackend::new())
}

//! Everything the shell needs from the engine side, behind one trait.
//!
//! Every agent, Demo included, runs on the real tool server from crate `tools`. Demo keeps its
//! own data directory and verifies with the canned `DemoSolver`.

use std::path::PathBuf;
use std::sync::Arc;

use contracts::{
    AgentDriver, AgentKind, BoxFuture, FromUi, LearnerView, McpEndpoint, Solver, ToUi,
};
use tokio::sync::mpsc::UnboundedSender;

use crate::demo::DemoDriver;
use crate::demo_content::DemoSolver;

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
    /// Keeps the real server running; dropping it stops the server.
    pub _guard: Option<Box<dyn Send>>,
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

/// The one place that picks a backend.
pub fn backend_for(kind: AgentKind) -> Arc<dyn Backend> {
    match kind {
        AgentKind::Demo => Arc::new(RealBackend::demo()),
        _ => Arc::new(RealBackend::new()),
    }
}

/// The real tutor MCP server from crate `tools`. With `demo`, it serves the scripted Demo agent.
pub struct RealBackend {
    demo: bool,
    pace: std::time::Duration,
}

impl RealBackend {
    pub fn new() -> Self {
        Self {
            demo: false,
            pace: std::time::Duration::ZERO,
        }
    }

    pub fn demo() -> Self {
        Self {
            demo: true,
            pace: std::time::Duration::from_millis(18),
        }
    }

    /// Delay between the Demo agent's streamed chunks; zero in tests.
    #[cfg(test)]
    pub fn with_pace(mut self, pace: std::time::Duration) -> Self {
        self.pace = pace;
        self
    }
}

impl Default for RealBackend {
    fn default() -> Self {
        Self::new()
    }
}

/// `tools::ToolServer` keeps serving until told to stop, so stop it when the shell lets go.
struct StopOnDrop(tools::ToolServer);

impl Drop for StopOnDrop {
    fn drop(&mut self) {
        self.0.shutdown();
    }
}

impl Backend for RealBackend {
    fn start(
        &self,
        cfg: ToolServerConfig,
        to_ui: UnboundedSender<ToUi>,
    ) -> BoxFuture<'_, anyhow::Result<ToolServer>> {
        let cfg = if self.demo {
            tools::ToolServerConfig {
                data_dir: cfg.data_dir.join("demo"),
                solvers: vec![Arc::new(DemoSolver)],
                author: AgentKind::Demo,
            }
        } else {
            tools::ToolServerConfig {
                data_dir: cfg.data_dir,
                solvers: cfg.solvers,
                author: cfg.author,
            }
        };
        Box::pin(async move {
            let server = tools::start(cfg, to_ui).await?;
            Ok(ToolServer {
                endpoint: server.endpoint.clone(),
                view: Arc::clone(&server.view),
                from_ui: server.from_ui.clone(),
                _guard: Some(Box::new(StopOnDrop(server))),
            })
        })
    }

    fn demo_driver(&self) -> Option<Arc<dyn AgentDriver>> {
        self.demo
            .then(|| Arc::new(DemoDriver::new().with_pace(self.pace)) as Arc<dyn AgentDriver>)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn real_backend_serves_on_loopback_and_stops_when_dropped() {
        let dir = std::env::temp_dir().join(format!("tutorio-shell-test-{}", uuid::Uuid::new_v4()));
        let (tx, _rx) = tokio::sync::mpsc::unbounded_channel();
        let cfg = ToolServerConfig {
            data_dir: dir.clone(),
            solvers: vec![],
            author: AgentKind::Claude,
        };
        let server = match backend_for(AgentKind::Claude).start(cfg, tx).await {
            Ok(s) => s,
            Err(e) => panic!("real backend did not start: {e}"),
        };
        assert_eq!(server.endpoint.name, "tutorio");
        assert!(!server.endpoint.bearer_token.is_empty());
        let addr = server
            .endpoint
            .url
            .strip_prefix("http://")
            .and_then(|r| r.split('/').next())
            .map(str::to_string)
            .unwrap_or_default();
        assert!(
            addr.starts_with("127.0.0.1:"),
            "not loopback: {}",
            server.endpoint.url
        );
        assert!(matches!(server.view.courses(), Ok(c) if c.is_empty()));
        assert!(tokio::net::TcpStream::connect(&addr).await.is_ok());

        drop(server);
        // Shutdown is asynchronous; give the listener a moment to close.
        let mut closed = false;
        for _ in 0..50 {
            if tokio::net::TcpStream::connect(&addr).await.is_err() {
                closed = true;
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
        assert!(closed, "server still listening after drop");
        let _ = std::fs::remove_dir_all(dir);
    }
}

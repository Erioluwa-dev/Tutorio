//! Everything the shell needs from the engine side, behind one trait.
//!
//! `Demo` runs on the in-memory fake (`fake.rs`); every real agent runs on crate `tools`.

use std::path::PathBuf;
use std::sync::Arc;

use contracts::{
    AgentDriver, AgentKind, BoxFuture, FromUi, LearnerView, McpEndpoint, Solver, ToUi,
};
use tokio::sync::mpsc::UnboundedSender;

use crate::fake::FakeBackend;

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
        AgentKind::Demo => Arc::new(FakeBackend::new()),
        _ => Arc::new(RealBackend),
    }
}

/// The real tutor MCP server from crate `tools`.
struct RealBackend;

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
        Box::pin(async move {
            let server = tools::start(
                tools::ToolServerConfig {
                    data_dir: cfg.data_dir,
                    solvers: cfg.solvers,
                    author: cfg.author,
                },
                to_ui,
            )
            .await?;
            Ok(ToolServer {
                endpoint: server.endpoint.clone(),
                view: Arc::clone(&server.view),
                from_ui: server.from_ui.clone(),
                _guard: Some(Box::new(StopOnDrop(server))),
            })
        })
    }

    fn demo_driver(&self) -> Option<Arc<dyn AgentDriver>> {
        None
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

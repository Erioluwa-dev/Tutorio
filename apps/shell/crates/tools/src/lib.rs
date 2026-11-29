//! The tutor's tool server: a streamable-HTTP MCP server on 127.0.0.1 behind a random bearer
//! token (D-38). It is the only thing the learner's agent CLI can use: tools to read progress, write
//! content that is verified before the learner sees it, and judge rubric criteria. There is no
//! tool that writes learner files or sets mastery or a grade.

mod args;
mod instruct;
mod logic;
mod server;
mod state;
mod ui;
mod workspace;

use std::path::PathBuf;
use std::sync::Arc;

use anyhow::Context;
use axum::extract::{Request, State};
use axum::http::{StatusCode, header};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use contracts::{AgentKind, FromUi, LearnerView, McpEndpoint, Solver, ToUi};
use rmcp::transport::streamable_http_server::{
    StreamableHttpServerConfig, StreamableHttpService, session::local::LocalSessionManager,
};
use store::Store;
use tokio::sync::mpsc::{UnboundedSender, unbounded_channel};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

pub use verify::VerifyOptions;

pub struct ToolServerConfig {
    /// Holds the SQLite store (`tutorio.db`) and the learner's `workspaces/<id>/`.
    pub data_dir: PathBuf,
    /// Independent solvers/reviewers for verification (see `verify`).
    pub solvers: Vec<Arc<dyn Solver>>,
    /// The agent driving the session; verification prefers a solver of a different kind.
    pub author: AgentKind,
}

pub struct ToolServer {
    /// Hand this to the agent driver: URL and bearer token.
    pub endpoint: McpEndpoint,
    /// Read access to progress for the TUI.
    pub view: Arc<dyn LearnerView>,
    /// Send submissions and hint requests here.
    pub from_ui: UnboundedSender<FromUi>,
    shutdown: CancellationToken,
    store: Arc<Store>,
}

impl ToolServer {
    /// Stops accepting requests and ends open sessions.
    pub fn shutdown(&self) {
        self.shutdown.cancel();
    }

    /// The underlying store, for the shell's own queries beyond `LearnerView`.
    pub fn store(&self) -> Arc<Store> {
        self.store.clone()
    }
}

/// Compares without stopping at the first differing byte, so response timing does not leak how
/// much of a guessed token was right.
fn tokens_match(given: &[u8], expected: &[u8]) -> bool {
    let mut diff = given.len() ^ expected.len();
    for (i, e) in expected.iter().enumerate() {
        diff |= usize::from(given.get(i).copied().unwrap_or(0) ^ e);
    }
    diff == 0
}

async fn require_token(State(token): State<Arc<str>>, req: Request, next: Next) -> Response {
    let presented = req
        .headers()
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.split_once(' '))
        .filter(|(scheme, _)| scheme.eq_ignore_ascii_case("bearer"))
        .map(|(_, t)| t.trim());
    match presented {
        Some(t) if tokens_match(t.as_bytes(), token.as_bytes()) => next.run(req).await,
        _ => (
            StatusCode::UNAUTHORIZED,
            [(header::WWW_AUTHENTICATE, "Bearer")],
            "missing or invalid bearer token",
        )
            .into_response(),
    }
}

/// 244 bits from the OS random source, as hex.
fn random_token() -> String {
    format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple())
}

pub async fn start(
    cfg: ToolServerConfig,
    to_ui: UnboundedSender<ToUi>,
) -> anyhow::Result<ToolServer> {
    start_with_options(cfg, to_ui, VerifyOptions::default()).await
}

/// `start` with explicit verification limits (timeouts, output caps), mainly for tests.
pub async fn start_with_options(
    cfg: ToolServerConfig,
    to_ui: UnboundedSender<ToUi>,
    verify: VerifyOptions,
) -> anyhow::Result<ToolServer> {
    std::fs::create_dir_all(&cfg.data_dir)
        .with_context(|| format!("create data dir {}", cfg.data_dir.display()))?;
    let workspaces = cfg.data_dir.join("workspaces");
    std::fs::create_dir_all(&workspaces)
        .with_context(|| format!("create {}", workspaces.display()))?;
    let store = Arc::new(
        Store::open(cfg.data_dir.join("tutorio.db")).context("open the learner database")?,
    );

    let shared = Arc::new(state::Shared::new(
        store.clone(),
        workspaces,
        cfg.solvers,
        cfg.author,
        verify,
        to_ui.clone(),
    ));

    let (from_ui, from_ui_rx) = unbounded_channel();
    tokio::spawn(ui::run(shared.clone(), from_ui_rx));

    let shutdown = CancellationToken::new();
    let handler = server::Tutor::new(shared);
    let service: StreamableHttpService<server::Tutor, LocalSessionManager> =
        StreamableHttpService::new(
            move || Ok(handler.clone()),
            Arc::default(),
            StreamableHttpServerConfig::default().with_cancellation_token(shutdown.child_token()),
        );

    let token = random_token();
    let router =
        axum::Router::new()
            .nest_service("/mcp", service)
            .layer(middleware::from_fn_with_state(
                Arc::<str>::from(token.as_str()),
                require_token,
            ));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .context("bind 127.0.0.1")?;
    let addr = listener.local_addr().context("read the bound address")?;

    let stop = shutdown.clone();
    tokio::spawn(async move {
        let served = axum::serve(listener, router)
            .with_graceful_shutdown(async move { stop.cancelled_owned().await })
            .await;
        if let Err(e) = served {
            // The shell is the only party that can tell the learner.
            let _ = to_ui.send(ToUi::Rejected {
                what: "tool server".into(),
                reason: format!("the tool server stopped: {e}"),
            });
        }
    });

    Ok(ToolServer {
        endpoint: McpEndpoint {
            name: "tutorio".into(),
            url: format!("http://{addr}/mcp"),
            bearer_token: token,
        },
        view: store.clone(),
        from_ui,
        shutdown,
        store,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn token_comparison() {
        assert!(tokens_match(b"abc", b"abc"));
        assert!(!tokens_match(b"abd", b"abc"));
        assert!(!tokens_match(b"ab", b"abc"));
        assert!(!tokens_match(b"abcd", b"abc"));
        assert!(!tokens_match(b"", b"abc"));
    }

    #[test]
    fn tokens_are_long_and_distinct() {
        let (a, b) = (random_token(), random_token());
        assert_eq!(a.len(), 64);
        assert_ne!(a, b);
    }
}

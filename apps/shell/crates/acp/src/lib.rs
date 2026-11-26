//! Agent Client Protocol client (JSON-RPC 2.0 over newline-delimited stdio), written from the
//! public protocol description. It drives Codex (`codex-acp`), OpenCode (`opencode acp`) and
//! Gemini (`gemini --experimental-acp`).
//!
//! The tutor boundary lives here: the client advertises no `fs` and no `terminal` capability, a
//! permission request is allowed only when it targets the tutorio MCP server, and every other
//! request from the agent gets a JSON-RPC method-not-found error.

mod proto;
mod session;

use std::path::{Path, PathBuf};
use std::time::Duration;

use contracts::{
    AgentDriver, AgentEvent, AgentKind, AgentSession, BoxFuture, ContractError, DriverConfig,
    SolveRequest, Solver,
};
use session::{Cmd, Handle, Launch};
use tokio::sync::mpsc::{UnboundedSender, unbounded_channel};

pub use proto::{PermissionPolicy, auth_message, is_auth_error, permission_result};

/// Find `name` on PATH (or accept it when it already contains a separator).
pub fn which(name: &str) -> Option<PathBuf> {
    if name.contains('/') {
        return Path::new(name).is_file().then(|| PathBuf::from(name));
    }
    let path = std::env::var_os("PATH")?;
    std::env::split_paths(&path)
        .map(|d| d.join(name))
        .find(|p| p.is_file())
}

/// The command that starts an ACP agent of this kind, or `None` for kinds that are not ACP.
/// Codex prefers an installed `codex-acp` and falls back to `npx`.
pub fn default_command(kind: AgentKind) -> Option<(String, Vec<String>)> {
    let v = |s: &[&str]| s.iter().map(|x| (*x).to_string()).collect::<Vec<_>>();
    match kind {
        AgentKind::Codex => {
            if which("codex-acp").is_some() {
                Some(("codex-acp".into(), vec![]))
            } else {
                Some(("npx".into(), v(&["-y", "@zed-industries/codex-acp"])))
            }
        }
        AgentKind::OpenCode => Some(("opencode".into(), v(&["acp"]))),
        AgentKind::Gemini => Some(("gemini".into(), v(&["--experimental-acp"]))),
        AgentKind::Claude | AgentKind::Demo => None,
    }
}

/// Is the CLI for this kind installed? Codex counts as available through `npx`.
pub fn is_available(kind: AgentKind) -> bool {
    match default_command(kind) {
        Some((prog, _)) => which(&prog).is_some(),
        None => false,
    }
}

fn command_for(
    kind: AgentKind,
    program: Option<&str>,
    args: &[String],
    model: Option<&str>,
) -> Result<(String, Vec<String>), ContractError> {
    if let Some(p) = program {
        return Ok((p.to_string(), args.to_vec()));
    }
    let (p, mut a) = default_command(kind)
        .ok_or_else(|| ContractError::Invalid(format!("{kind:?} is not an ACP agent")))?;
    a.extend(args.iter().cloned());
    if let (AgentKind::Gemini, Some(m)) = (kind, model) {
        a.push("--model".into());
        a.push(m.to_string());
    }
    Ok((p, a))
}

/// Starts long-lived tutor sessions on one ACP agent.
pub struct AcpDriver {
    kind: AgentKind,
}

impl AcpDriver {
    pub fn new(kind: AgentKind) -> Self {
        Self { kind }
    }
}

impl AgentDriver for AcpDriver {
    fn kind(&self) -> AgentKind {
        self.kind
    }

    fn start(
        &self,
        config: DriverConfig,
        events: UnboundedSender<AgentEvent>,
    ) -> Result<Box<dyn AgentSession>, ContractError> {
        let (program, args) = command_for(
            self.kind,
            config.program.as_deref(),
            &config.args,
            config.model.as_deref(),
        )?;
        let launch = Launch {
            kind: self.kind,
            program,
            args,
            env: config.env,
            cwd: config.cwd,
            policy: PermissionPolicy::McpServer(config.mcp.name.clone()),
            mcp: vec![config.mcp],
            system_prompt: config.system_prompt,
        };
        let handle = session::spawn(launch, events)?;
        Ok(Box::new(AcpSession { handle }))
    }
}

struct AcpSession {
    handle: Handle,
}

impl AgentSession for AcpSession {
    fn send(&mut self, text: String) -> Result<(), ContractError> {
        self.handle.command(Cmd::Prompt(text))
    }

    fn cancel(&mut self) -> Result<(), ContractError> {
        self.handle.command(Cmd::Cancel)
    }

    fn shutdown(&mut self) {
        self.handle.shutdown();
    }
}

/// One-shot, tool-less request: no MCP servers, every permission denied, final text returned.
pub struct AcpSolver {
    kind: AgentKind,
    program: Option<String>,
    args: Vec<String>,
}

impl AcpSolver {
    pub fn new(kind: AgentKind) -> Self {
        Self {
            kind,
            program: None,
            args: Vec::new(),
        }
    }

    /// Override the command (used by tests and for custom installs).
    pub fn with_command(mut self, program: impl Into<String>, args: Vec<String>) -> Self {
        self.program = Some(program.into());
        self.args = args;
        self
    }

    async fn run(&self, req: SolveRequest) -> Result<String, ContractError> {
        let (program, args) = command_for(self.kind, self.program.as_deref(), &self.args, None)?;
        let cwd = std::env::temp_dir().join(format!("tutorio-solver-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&cwd)
            .map_err(|e| ContractError::Io(format!("could not create solver dir: {e}")))?;
        let (tx, mut rx) = unbounded_channel();
        let launch = Launch {
            kind: self.kind,
            program,
            args,
            env: Vec::new(),
            cwd: cwd.clone(),
            mcp: Vec::new(),
            policy: PermissionPolicy::DenyAll,
            system_prompt: String::new(),
        };
        let mut handle = session::spawn(launch, tx)?;
        let result = async {
            handle.command(Cmd::Prompt(req.prompt.clone()))?;
            let mut text = String::new();
            let deadline = tokio::time::Instant::now() + Duration::from_secs(req.timeout_secs);
            loop {
                let ev = tokio::time::timeout_at(deadline, rx.recv())
                    .await
                    .map_err(|_| {
                        ContractError::Io(format!(
                            "the solver did not answer within {}s",
                            req.timeout_secs
                        ))
                    })?;
                match ev {
                    Some(AgentEvent::Text { delta }) => text.push_str(&delta),
                    Some(AgentEvent::TurnEnded { .. }) => return Ok(text),
                    Some(AgentEvent::Failed { message }) => return Err(ContractError::Io(message)),
                    Some(_) => {}
                    None => {
                        return Err(ContractError::Io(
                            "the solver ended without an answer".into(),
                        ));
                    }
                }
            }
        }
        .await;
        // Shutdown joins threads and waits on the child, so keep it off the async worker.
        let cleanup = tokio::task::spawn_blocking(move || {
            handle.shutdown();
            if let Err(e) = std::fs::remove_dir_all(&cwd) {
                tracing::debug!("solver dir cleanup: {e}");
            }
        });
        if cleanup.await.is_err() {
            tracing::warn!("solver cleanup task panicked");
        }
        result
    }
}

impl Solver for AcpSolver {
    fn kind(&self) -> AgentKind {
        self.kind
    }

    fn solve(&self, req: SolveRequest) -> BoxFuture<'_, Result<String, ContractError>> {
        Box::pin(self.run(req))
    }
}

//! Claude Code CLI driver. One long-lived `claude -p` process speaks stream-json on stdin and
//! stdout; the only tools it has are the tutorio MCP server's. Sign-in is the learner's own
//! login unless `agent.json` says otherwise (see `config`).

pub mod config;
mod stream;

use std::io::{BufRead, BufReader, Read, Write};
use std::path::Path;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{RecvTimeoutError, channel};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::Duration;

use contracts::{
    AgentDriver, AgentEvent, AgentKind, AgentSession, BoxFuture, ContractError, DriverConfig,
    SolveRequest, Solver,
};
use serde_json::{Value, json};
use tokio::sync::mpsc::UnboundedSender;

pub use config::{AgentConfig, Auth};
use stream::StreamMapper;

/// Built-in tools denied on top of `--tools ""`, so a future CLI default cannot widen the set.
const DENIED_BUILTINS: &str =
    "Bash,Read,Write,Edit,MultiEdit,NotebookEdit,Glob,Grep,WebFetch,WebSearch,Task,Agent,TodoWrite";

fn mcp_config_json(mcp: &contracts::McpEndpoint) -> String {
    json!({
        "mcpServers": {
            mcp.name.clone(): {
                "type": "http",
                "url": mcp.url,
                "headers": { "Authorization": format!("Bearer {}", mcp.bearer_token) }
            }
        }
    })
    .to_string()
}

/// Arguments for the long-lived tutor process. The flag order keeps every variadic flag
/// (`--tools`, `--allowedTools`, `--mcp-config`) directly before another `--flag`.
/// `mcp_config_path` is a 0600 file holding [`mcp_config_json`]: passing the JSON inline would
/// put the bearer token in argv, where any local user can read it with `ps`.
pub fn build_args(
    cfg: &DriverConfig,
    model: Option<&str>,
    resume: Option<&str>,
    mcp_config_path: &str,
) -> Vec<String> {
    let s = |x: &str| x.to_string();
    let mut a = vec![
        s("-p"),
        s("--input-format"),
        s("stream-json"),
        s("--output-format"),
        s("stream-json"),
        s("--verbose"),
        s("--include-partial-messages"),
        s("--strict-mcp-config"),
        s("--mcp-config"),
        s(mcp_config_path),
        s("--allowedTools"),
        format!("mcp__{}__*", cfg.mcp.name),
        s("--tools"),
        s(""),
        s("--disallowedTools"),
        s(DENIED_BUILTINS),
        s("--permission-mode"),
        s("dontAsk"),
        s("--permission-prompts"),
        s("none"),
        s("--setting-sources"),
        s(""),
        s("--disable-slash-commands"),
        s("--append-system-prompt"),
        cfg.system_prompt.clone(),
    ];
    if let Some(m) = model {
        a.push(s("--model"));
        a.push(s(m));
    }
    if let Some(r) = resume {
        a.push(s("--resume"));
        a.push(s(r));
    }
    a.extend(cfg.args.iter().cloned());
    a
}

/// Arguments for the one-shot, tool-less solver. The prompt goes on stdin.
pub fn build_solver_args(model: Option<&str>) -> Vec<String> {
    let s = |x: &str| x.to_string();
    let mut a = vec![
        s("-p"),
        s("--output-format"),
        s("json"),
        s("--strict-mcp-config"),
        s("--mcp-config"),
        s(r#"{"mcpServers":{}}"#),
        s("--tools"),
        s(""),
        s("--permission-mode"),
        s("dontAsk"),
        s("--permission-prompts"),
        s("none"),
        s("--setting-sources"),
        s(""),
        s("--disable-slash-commands"),
        s("--no-session-persistence"),
    ];
    if let Some(m) = model {
        a.push(s("--model"));
        a.push(s(m));
    }
    a
}

fn lookup_env(n: &str) -> Option<String> {
    std::env::var(n).ok()
}

fn apply_env(
    cmd: &mut Command,
    cfg: &AgentConfig,
    extra: &[(String, String)],
) -> Result<(), ContractError> {
    let ops = config::env_ops(cfg, extra, &lookup_env)?;
    for (k, v) in ops.set {
        cmd.env(k, v);
    }
    // After the sets, so the login policy wins.
    for k in ops.remove {
        cmd.env_remove(k);
    }
    Ok(())
}

/// Starts long-lived tutor sessions on the Claude Code CLI.
#[derive(Default)]
pub struct ClaudeDriver {
    config: Option<AgentConfig>,
    resume: Option<String>,
}

impl ClaudeDriver {
    pub fn new() -> Self {
        Self::default()
    }

    /// Use this config instead of reading `agent.json`.
    pub fn with_config(mut self, config: AgentConfig) -> Self {
        self.config = Some(config);
        self
    }

    /// Continue an earlier Claude Code session (`--resume`).
    pub fn with_resume(mut self, session_id: impl Into<String>) -> Self {
        self.resume = Some(session_id.into());
        self
    }
}

/// Is the `claude` CLI installed (honouring `claude_bin` from the config)?
pub fn is_available() -> bool {
    let bin = config::load()
        .ok()
        .and_then(|c| c.claude_bin)
        .unwrap_or_else(|| "claude".into());
    which(&bin)
}

fn which(name: &str) -> bool {
    if name.contains('/') {
        return Path::new(name).is_file();
    }
    std::env::var_os("PATH")
        .is_some_and(|p| std::env::split_paths(&p).any(|d| d.join(name).is_file()))
}

impl AgentDriver for ClaudeDriver {
    fn kind(&self) -> AgentKind {
        AgentKind::Claude
    }

    fn start(
        &self,
        config: DriverConfig,
        events: UnboundedSender<AgentEvent>,
    ) -> Result<Box<dyn AgentSession>, ContractError> {
        let agent_cfg = match &self.config {
            Some(c) => c.clone(),
            None => config::load()?,
        };
        let program = config
            .program
            .clone()
            .or(agent_cfg.claude_bin.clone())
            .unwrap_or_else(|| "claude".into());
        let model = config.model.clone().or(agent_cfg.model.clone());
        let mcp_path = config.cwd.join(".tutorio-mcp.json");
        config::write_to(&mcp_path, &mcp_config_json(&config.mcp))?;
        let args = build_args(
            &config,
            model.as_deref(),
            self.resume.as_deref(),
            &mcp_path.to_string_lossy(),
        );
        let mut cmd = Command::new(&program);
        cmd.args(&args)
            .current_dir(&config.cwd)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        apply_env(&mut cmd, &agent_cfg, &config.env)?;
        let mut child = cmd.spawn().map_err(|e| {
            ContractError::Io(format!(
                "could not start `{program}`: {e}. Is Claude Code installed and on your PATH?"
            ))
        })?;
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| ContractError::Io("claude has no stdin pipe".into()))?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| ContractError::Io("claude has no stdout pipe".into()))?;
        let stderr = child
            .stderr
            .take()
            .ok_or_else(|| ContractError::Io("claude has no stderr pipe".into()))?;

        let child = Arc::new(Mutex::new(child));
        let shutting = Arc::new(AtomicBool::new(false));
        let tail: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));

        let tail_w = Arc::clone(&tail);
        let err_thread = std::thread::Builder::new()
            .name("claude-stderr".into())
            .spawn(move || {
                for line in BufReader::new(stderr).lines().map_while(Result::ok) {
                    tracing::debug!(target: "claude::stderr", "{line}");
                    if let Ok(mut t) = tail_w.lock() {
                        if t.len() >= 30 {
                            t.remove(0);
                        }
                        t.push(line);
                    }
                }
            })
            .map_err(|e| ContractError::Io(format!("could not start stderr thread: {e}")))?;

        let mut mapper = StreamMapper::new(&config.mcp.name);
        let (child_r, shutting_r, tail_r) =
            (Arc::clone(&child), Arc::clone(&shutting), Arc::clone(&tail));
        let out_thread = std::thread::Builder::new()
            .name("claude-stdout".into())
            .spawn(move || {
                let mut fatal = false;
                for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                    let m = mapper.map_line(&line);
                    for e in m.events {
                        // A closed receiver means the UI is gone; shutdown follows.
                        let _ = events.send(e);
                    }
                    if m.fatal {
                        fatal = true;
                        break;
                    }
                }
                if fatal {
                    if let Ok(mut c) = child_r.lock()
                        && let Err(e) = c.kill()
                    {
                        tracing::debug!("claude kill after fatal init: {e}");
                    }
                    return;
                }
                if shutting_r.load(Ordering::SeqCst) {
                    return;
                }
                // Stdout closed on its own: the CLI exited or crashed.
                let status = child_r.lock().ok().and_then(|mut c| c.wait().ok());
                let stderr_tail = tail_r.lock().map(|t| t.join("\n")).unwrap_or_default();
                let mut message = format!(
                    "Claude Code exited unexpectedly ({}).",
                    status.map_or("unknown status".into(), |s| s.to_string())
                );
                if !stderr_tail.trim().is_empty() {
                    message.push_str("\nIts last output:\n");
                    message.push_str(&stderr_tail);
                }
                let _ = events.send(AgentEvent::Failed { message });
            })
            .map_err(|e| ContractError::Io(format!("could not start reader thread: {e}")))?;

        Ok(Box::new(ClaudeSession {
            child,
            stdin: Some(stdin),
            shutting,
            threads: vec![out_thread, err_thread],
            next_request: 1,
        }))
    }
}

struct ClaudeSession {
    child: Arc<Mutex<Child>>,
    stdin: Option<ChildStdin>,
    shutting: Arc<AtomicBool>,
    threads: Vec<JoinHandle<()>>,
    next_request: u64,
}

impl ClaudeSession {
    fn write_line(&mut self, v: &Value) -> Result<(), ContractError> {
        let stdin = self
            .stdin
            .as_mut()
            .ok_or_else(|| ContractError::Io("the Claude session has ended".into()))?;
        let mut line = v.to_string();
        line.push('\n');
        stdin
            .write_all(line.as_bytes())
            .and_then(|()| stdin.flush())
            .map_err(|e| ContractError::Io(format!("could not write to Claude Code: {e}")))
    }
}

impl AgentSession for ClaudeSession {
    fn send(&mut self, text: String) -> Result<(), ContractError> {
        self.write_line(&json!({
            "type": "user",
            "message": { "role": "user", "content": [{ "type": "text", "text": text }] }
        }))
    }

    fn cancel(&mut self) -> Result<(), ContractError> {
        let id = self.next_request;
        self.next_request += 1;
        self.write_line(&json!({
            "type": "control_request",
            "request_id": format!("req_{id}"),
            "request": { "subtype": "interrupt" }
        }))
    }

    fn shutdown(&mut self) {
        self.shutting.store(true, Ordering::SeqCst);
        // Closing stdin first lets a healthy CLI exit; the kill covers a stuck one.
        self.stdin = None;
        if let Ok(mut c) = self.child.lock() {
            if let Err(e) = c.kill() {
                tracing::debug!("claude kill: {e}");
            }
            if let Err(e) = c.wait() {
                tracing::debug!("claude wait: {e}");
            }
        }
        for t in self.threads.drain(..) {
            if t.join().is_err() {
                tracing::warn!("claude reader thread panicked");
            }
        }
    }
}

impl Drop for ClaudeSession {
    fn drop(&mut self) {
        self.shutdown();
    }
}

/// One-shot `claude -p` with no tools and no MCP servers.
#[derive(Default)]
pub struct ClaudeSolver {
    config: Option<AgentConfig>,
    program: Option<String>,
}

impl ClaudeSolver {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn with_config(mut self, config: AgentConfig) -> Self {
        self.config = Some(config);
        self
    }

    /// Override the CLI path (tests).
    pub fn with_program(mut self, program: impl Into<String>) -> Self {
        self.program = Some(program.into());
        self
    }

    fn run_blocking(&self, req: &SolveRequest) -> Result<String, ContractError> {
        let cfg = match &self.config {
            Some(c) => c.clone(),
            None => config::load()?,
        };
        let program = self
            .program
            .clone()
            .or(cfg.claude_bin.clone())
            .unwrap_or_else(|| "claude".into());
        let cwd = std::env::temp_dir().join(format!("tutorio-solver-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&cwd)
            .map_err(|e| ContractError::Io(format!("could not create solver dir: {e}")))?;
        let result = (|| {
            let mut cmd = Command::new(&program);
            cmd.args(build_solver_args(cfg.model.as_deref()))
                .current_dir(&cwd)
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped());
            apply_env(&mut cmd, &cfg, &[])?;
            let mut child = cmd
                .spawn()
                .map_err(|e| ContractError::Io(format!("could not start `{program}`: {e}")))?;
            let (mut stdin, mut stdout, mut stderr) =
                match (child.stdin.take(), child.stdout.take(), child.stderr.take()) {
                    (Some(i), Some(o), Some(e)) => (i, o, e),
                    _ => return Err(ContractError::Io("claude has no stdio pipes".into())),
                };
            let prompt = req.prompt.clone();
            // Separate threads so a full pipe in either direction cannot stall the others.
            std::thread::spawn(move || {
                if let Err(e) = stdin.write_all(prompt.as_bytes()) {
                    tracing::debug!("claude solver stdin: {e}");
                }
            });
            std::thread::spawn(move || {
                let mut sink = String::new();
                if let Err(e) = stderr.read_to_string(&mut sink) {
                    tracing::debug!("claude solver stderr: {e}");
                }
            });
            let (tx, rx) = channel();
            std::thread::spawn(move || {
                let mut out = String::new();
                let r = stdout.read_to_string(&mut out).map(|_| out);
                // The waiter may have timed out and gone.
                let _ = tx.send(r);
            });
            match rx.recv_timeout(Duration::from_secs(req.timeout_secs)) {
                Ok(Ok(out)) => {
                    if let Err(e) = child.wait() {
                        tracing::debug!("claude solver wait: {e}");
                    }
                    parse_solver_output(&out)
                }
                Ok(Err(e)) => Err(ContractError::Io(format!(
                    "could not read Claude output: {e}"
                ))),
                Err(RecvTimeoutError::Timeout) => {
                    if let Err(e) = child.kill() {
                        tracing::debug!("claude solver kill: {e}");
                    }
                    if let Err(e) = child.wait() {
                        tracing::debug!("claude solver wait: {e}");
                    }
                    Err(ContractError::Io(format!(
                        "the solver did not answer within {}s",
                        req.timeout_secs
                    )))
                }
                Err(RecvTimeoutError::Disconnected) => {
                    Err(ContractError::Io("the Claude output reader stopped".into()))
                }
            }
        })();
        if let Err(e) = std::fs::remove_dir_all(&cwd) {
            tracing::debug!("solver dir cleanup: {e}");
        }
        result
    }
}

/// `--output-format json` prints one result object (older builds print an array of messages).
pub fn parse_solver_output(out: &str) -> Result<String, ContractError> {
    let v: Value = serde_json::from_str(out.trim()).map_err(|e| {
        ContractError::Invalid(format!("Claude returned output that is not JSON: {e}"))
    })?;
    let result = match &v {
        Value::Array(items) => items
            .iter()
            .rev()
            .find(|i| i.get("type").and_then(Value::as_str) == Some("result"))
            .cloned(),
        Value::Object(_) => Some(v.clone()),
        _ => None,
    }
    .ok_or_else(|| ContractError::Invalid("Claude output had no result".into()))?;
    let text = result
        .get("result")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    if result
        .get("is_error")
        .and_then(Value::as_bool)
        .unwrap_or(false)
    {
        return Err(ContractError::Io(stream::error_message(&text)));
    }
    Ok(text)
}

impl Solver for ClaudeSolver {
    fn kind(&self) -> AgentKind {
        AgentKind::Claude
    }

    fn solve(&self, req: SolveRequest) -> BoxFuture<'_, Result<String, ContractError>> {
        Box::pin(async move {
            let this = ClaudeSolver {
                config: self.config.clone(),
                program: self.program.clone(),
            };
            tokio::task::spawn_blocking(move || this.run_blocking(&req))
                .await
                .map_err(|e| ContractError::Io(format!("solver task failed: {e}")))?
        })
    }
}

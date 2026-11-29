//! One ACP agent process and the thread that speaks to it.
//!
//! Threads (all plain std threads, so the sync `AgentSession` trait needs no runtime):
//! - a stdout reader that forwards complete lines to the session loop,
//! - a stderr reader that keeps a tail for error messages and logs every line,
//! - the session loop, which owns the child and its stdin and is the only writer.
//!
//! The loop receives lines and commands on one channel, so it never blocks on one while the
//! other has work, and the readers never wait on the loop (the channel is unbounded). That is
//! what keeps a chatty agent from deadlocking against a slow UI.

use std::collections::{HashMap, VecDeque};
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{Receiver, Sender, channel};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;

use contracts::{AgentEvent, AgentKind, ContractError, McpEndpoint};
use serde_json::{Value, json};
use tokio::sync::mpsc::UnboundedSender;

use crate::proto::{self, PermissionPolicy};

pub(crate) struct Launch {
    pub kind: AgentKind,
    pub program: String,
    pub args: Vec<String>,
    pub env: Vec<(String, String)>,
    pub cwd: PathBuf,
    pub mcp: Vec<McpEndpoint>,
    pub policy: PermissionPolicy,
    /// ACP has no system-prompt field, so it rides in front of the first user message.
    pub system_prompt: String,
}

pub(crate) enum Cmd {
    Prompt(String),
    Cancel,
    Shutdown,
}

enum Msg {
    Line(String),
    StdoutClosed,
    Cmd(Cmd),
}

pub(crate) struct Handle {
    tx: Sender<Msg>,
    join: Option<JoinHandle<()>>,
}

impl Handle {
    pub fn command(&self, cmd: Cmd) -> Result<(), ContractError> {
        self.tx
            .send(Msg::Cmd(cmd))
            .map_err(|_| ContractError::Io("the agent session has ended".into()))
    }

    pub fn shutdown(&mut self) {
        // Ignore a send error: the loop already ended.
        let _ = self.tx.send(Msg::Cmd(Cmd::Shutdown));
        if let Some(j) = self.join.take() {
            // The loop kills the child before it returns, so this is bounded.
            if j.join().is_err() {
                tracing::warn!("acp session thread panicked");
            }
        }
    }
}

impl Drop for Handle {
    fn drop(&mut self) {
        self.shutdown();
    }
}

fn resolve_env(v: &str) -> Result<String, ContractError> {
    match v.strip_prefix("env:") {
        Some(name) => std::env::var(name)
            .map_err(|_| ContractError::Invalid(format!("environment variable {name} is not set"))),
        None => Ok(v.to_string()),
    }
}

pub(crate) fn spawn(
    launch: Launch,
    events: UnboundedSender<AgentEvent>,
) -> Result<Handle, ContractError> {
    let mut cmd = Command::new(contracts::exe::program_path(&launch.program));
    cmd.args(&launch.args)
        .current_dir(&launch.cwd)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    for (k, v) in &launch.env {
        cmd.env(k, resolve_env(v)?);
    }
    let mut child = cmd.spawn().map_err(|e| {
        ContractError::Io(format!(
            "could not start `{}`: {e}. Is it installed and on your PATH?",
            launch.program
        ))
    })?;
    let missing = |what: &str| ContractError::Io(format!("agent process has no {what} pipe"));
    let stdin = child.stdin.take().ok_or_else(|| missing("stdin"))?;
    let stdout = child.stdout.take().ok_or_else(|| missing("stdout"))?;
    let stderr = child.stderr.take().ok_or_else(|| missing("stderr"))?;

    let (tx, rx) = channel::<Msg>();
    let out_tx = tx.clone();
    std::thread::Builder::new()
        .name("acp-stdout".into())
        .spawn(move || {
            for line in BufReader::new(stdout).lines() {
                match line {
                    Ok(l) => {
                        if out_tx.send(Msg::Line(l)).is_err() {
                            return;
                        }
                    }
                    Err(e) => {
                        tracing::debug!("acp stdout read error: {e}");
                        break;
                    }
                }
            }
            // The session loop may already be gone; nothing to do then.
            let _ = out_tx.send(Msg::StdoutClosed);
        })
        .map_err(|e| ContractError::Io(format!("could not start reader thread: {e}")))?;

    let tail: Arc<Mutex<VecDeque<String>>> = Arc::new(Mutex::new(VecDeque::new()));
    let tail_w = Arc::clone(&tail);
    let err_thread = std::thread::Builder::new()
        .name("acp-stderr".into())
        .spawn(move || {
            for line in BufReader::new(stderr).lines().map_while(Result::ok) {
                tracing::debug!(target: "acp::stderr", "{line}");
                if let Ok(mut t) = tail_w.lock() {
                    if t.len() >= 30 {
                        t.pop_front();
                    }
                    t.push_back(line);
                }
            }
        })
        .map_err(|e| ContractError::Io(format!("could not start stderr thread: {e}")))?;

    let join = std::thread::Builder::new()
        .name("acp-session".into())
        .spawn(move || {
            let mut lp = Loop::new(launch, stdin, events);
            lp.run(&rx, &mut child, err_thread, &tail);
        })
        .map_err(|e| ContractError::Io(format!("could not start session thread: {e}")))?;
    Ok(Handle {
        tx,
        join: Some(join),
    })
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Pending {
    Initialize,
    Authenticate,
    NewSession,
    Prompt,
}

struct Loop {
    launch: Launch,
    stdin: ChildStdin,
    events: UnboundedSender<AgentEvent>,
    next_id: u64,
    pending: HashMap<u64, Pending>,
    session_id: Option<String>,
    queued: VecDeque<String>,
    prompt_in_flight: bool,
    sent_first_prompt: bool,
    auth_methods: Vec<String>,
    auth_tried: bool,
    titles: HashMap<String, String>,
    done: bool,
}

impl Loop {
    fn new(launch: Launch, stdin: ChildStdin, events: UnboundedSender<AgentEvent>) -> Self {
        Self {
            launch,
            stdin,
            events,
            next_id: 1,
            pending: HashMap::new(),
            session_id: None,
            queued: VecDeque::new(),
            prompt_in_flight: false,
            sent_first_prompt: false,
            auth_methods: Vec::new(),
            auth_tried: false,
            titles: HashMap::new(),
            done: false,
        }
    }

    fn emit(&self, e: AgentEvent) {
        // A closed receiver means the UI is gone; the next shutdown cleans up.
        let _ = self.events.send(e);
    }

    fn fail(&mut self, message: String) {
        self.emit(AgentEvent::Failed { message });
        self.done = true;
    }

    fn write(&mut self, v: &Value) {
        let mut line = v.to_string();
        line.push('\n');
        if let Err(e) = self
            .stdin
            .write_all(line.as_bytes())
            .and_then(|()| self.stdin.flush())
            && !self.done
        {
            self.fail(format!("could not write to the agent: {e}"));
        }
    }

    fn request(&mut self, method: &str, params: Value, kind: Pending) {
        let id = self.next_id;
        self.next_id += 1;
        self.pending.insert(id, kind);
        self.write(&json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params }));
    }

    fn notify(&mut self, method: &str, params: Value) {
        self.write(&json!({ "jsonrpc": "2.0", "method": method, "params": params }));
    }

    fn run(
        &mut self,
        rx: &Receiver<Msg>,
        child: &mut Child,
        err_thread: JoinHandle<()>,
        tail: &Arc<Mutex<VecDeque<String>>>,
    ) {
        self.request(
            "initialize",
            proto::initialize_params(),
            Pending::Initialize,
        );
        let mut crashed = false;
        while !self.done {
            let Ok(msg) = rx.recv() else { break };
            match msg {
                Msg::Line(l) => self.on_line(&l),
                Msg::StdoutClosed => {
                    crashed = true;
                    break;
                }
                Msg::Cmd(Cmd::Shutdown) => break,
                Msg::Cmd(Cmd::Cancel) => {
                    if let Some(sid) = self.session_id.clone() {
                        self.notify("session/cancel", json!({ "sessionId": sid }));
                    }
                }
                Msg::Cmd(Cmd::Prompt(t)) => {
                    self.queued.push_back(t);
                    self.pump();
                }
            }
        }
        // Kill first so both reader threads see EOF and the join below cannot hang.
        if let Err(e) = child.kill() {
            tracing::debug!("acp child kill: {e}");
        }
        let status = child.wait().ok();
        if err_thread.join().is_err() {
            tracing::warn!("acp stderr thread panicked");
        }
        if crashed && !self.done {
            let stderr = tail
                .lock()
                .map(|t| t.iter().cloned().collect::<Vec<_>>().join("\n"))
                .unwrap_or_default();
            let mut m = format!(
                "The agent process exited unexpectedly ({}).",
                status.map_or("unknown status".to_string(), |s| s.to_string())
            );
            if !stderr.trim().is_empty() {
                m.push_str("\nIts last output:\n");
                m.push_str(&stderr);
            }
            self.emit(AgentEvent::Failed { message: m });
        }
    }

    /// Send the next queued prompt if the session is ready and idle.
    fn pump(&mut self) {
        if self.prompt_in_flight {
            return;
        }
        let Some(sid) = self.session_id.clone() else {
            return;
        };
        let Some(text) = self.queued.pop_front() else {
            return;
        };
        let text = if self.sent_first_prompt || self.launch.system_prompt.is_empty() {
            text
        } else {
            format!("{}\n\n---\n\n{}", self.launch.system_prompt, text)
        };
        self.sent_first_prompt = true;
        self.prompt_in_flight = true;
        self.request(
            "session/prompt",
            proto::prompt_params(&sid, &text),
            Pending::Prompt,
        );
    }

    fn on_line(&mut self, line: &str) {
        if line.trim().is_empty() {
            return;
        }
        let Ok(v) = serde_json::from_str::<Value>(line) else {
            // Some agents print banners to stdout before they speak JSON-RPC.
            tracing::debug!("acp: ignoring non-JSON stdout line: {line}");
            return;
        };
        let method = v.get("method").and_then(Value::as_str).map(str::to_string);
        let id = v.get("id").cloned();
        match (method, id) {
            (Some(m), Some(id)) => {
                self.on_request(&m, id, v.get("params").cloned().unwrap_or(Value::Null))
            }
            (Some(m), None) => {
                self.on_notification(&m, &v.get("params").cloned().unwrap_or(Value::Null))
            }
            (None, Some(id)) => self.on_response(&id, &v),
            (None, None) => {}
        }
    }

    fn reply_ok(&mut self, id: Value, result: Value) {
        self.write(&json!({ "jsonrpc": "2.0", "id": id, "result": result }));
    }

    fn reply_err(&mut self, id: Value, code: i64, message: &str) {
        self.write(
            &json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } }),
        );
    }

    fn on_request(&mut self, method: &str, id: Value, params: Value) {
        match method {
            "session/request_permission" => {
                let result = proto::permission_result(&self.launch.policy, &params);
                self.reply_ok(id, result);
            }
            // fs/* and terminal/* were not advertised; answering anything else the same way keeps
            // a misbehaving agent from getting a capability by asking.
            _ => self.reply_err(id, proto::METHOD_NOT_FOUND, "Method not found"),
        }
    }

    fn on_notification(&mut self, method: &str, params: &Value) {
        if method == "session/update"
            && let Some(u) = params.get("update")
        {
            for e in proto::map_update(u, &mut self.titles) {
                self.emit(e);
            }
        }
    }

    fn rpc_error(&mut self, pending: Pending, err: &Value) {
        let code = err.get("code").and_then(Value::as_i64).unwrap_or(0);
        let msg = err
            .get("message")
            .and_then(Value::as_str)
            .unwrap_or("unknown error");
        if proto::is_auth_error(code, msg) {
            if pending == Pending::NewSession && !self.auth_tried && !self.auth_methods.is_empty() {
                // Some agents only unlock their stored login after an explicit `authenticate`.
                self.auth_tried = true;
                let method = self.auth_methods[0].clone();
                self.request(
                    "authenticate",
                    json!({ "methodId": method }),
                    Pending::Authenticate,
                );
                return;
            }
            self.fail(proto::auth_message(self.launch.kind));
            return;
        }
        match pending {
            Pending::Prompt => {
                // The session is still usable after a failed turn.
                self.prompt_in_flight = false;
                self.emit(AgentEvent::Failed {
                    message: format!("The agent returned an error: {msg}"),
                });
                self.pump();
            }
            _ => self.fail(format!("The agent returned an error: {msg}")),
        }
    }

    fn on_response(&mut self, id: &Value, v: &Value) {
        let Some(pending) = id.as_u64().and_then(|n| self.pending.remove(&n)) else {
            return;
        };
        if let Some(err) = v.get("error") {
            self.rpc_error(pending, err);
            return;
        }
        let result = v.get("result").cloned().unwrap_or(Value::Null);
        match pending {
            Pending::Initialize => {
                self.auth_methods = result
                    .get("authMethods")
                    .and_then(Value::as_array)
                    .map(|a| {
                        a.iter()
                            .filter_map(|m| m.get("id").and_then(Value::as_str).map(str::to_string))
                            .collect()
                    })
                    .unwrap_or_default();
                // Only an explicit `false` is fatal: agents that omit the field may still take HTTP servers.
                let http = result
                    .pointer("/agentCapabilities/mcpCapabilities/http")
                    .and_then(Value::as_bool);
                if http == Some(false) && !self.launch.mcp.is_empty() {
                    self.fail("This agent cannot connect to HTTP MCP servers, so it cannot reach the tutor tools. Pick another agent.".into());
                    return;
                }
                self.new_session();
            }
            Pending::Authenticate => self.new_session(),
            Pending::NewSession => match result.get("sessionId").and_then(Value::as_str) {
                Some(sid) => {
                    self.session_id = Some(sid.to_string());
                    self.emit(AgentEvent::Started {
                        session_id: sid.to_string(),
                    });
                    self.pump();
                }
                None => self.fail("The agent did not return a session id.".into()),
            },
            Pending::Prompt => {
                self.prompt_in_flight = false;
                let stop = result
                    .get("stopReason")
                    .and_then(Value::as_str)
                    .unwrap_or("end_turn")
                    .to_string();
                self.emit(AgentEvent::TurnEnded {
                    stop_reason: stop,
                    cost_usd: None,
                });
                self.pump();
            }
        }
    }

    fn new_session(&mut self) {
        let params = proto::new_session_params(&self.launch.cwd, &self.launch.mcp);
        self.request("session/new", params, Pending::NewSession);
    }
}

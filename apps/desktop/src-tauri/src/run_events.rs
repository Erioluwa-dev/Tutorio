//! Dev Mode run events (D-39, A-012): one event per agent step, mirrored from `packages/core/src/run-event.ts`.
//!
//! Field names and value sets match that contract, so the same React island can render web and desktop runs.
//! Events go to the webview as `tutorio:run-event` and are appended to the `run_log` table, so a reopened run
//! replays its trace through the `run_log` command. Unlike web events, these carry `toolName` and `args`.

use std::collections::HashMap;
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, OnceLock};

use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use time::{OffsetDateTime, format_description::well_known::Rfc3339};

/// Webview event name the Run pane (A-013) listens to.
pub const EVENT_NAME: &str = "tutorio:run-event";
/// The authoring MCP tools are reported by the authoring server itself (with real timings), so the stream
/// parser skips them rather than emit each call twice.
const AUTHORING_PREFIX: &str = "mcp__tutorio__";

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum RunEventKind {
    Stage,
    Step,
    Tool,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum RunEventState {
    Pending,
    Running,
    Succeeded,
    Failed,
    /// Waiting, not failed (A-009); the contract has it, so a replayed web-shaped event still parses.
    Paused,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct RunCounts {
    pub done: u32,
    pub total: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub passed: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub failed: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RunEvent {
    pub run_id: String,
    /// The run this step is nested in; `null` for a top-level step.
    pub parent_id: Option<String>,
    pub kind: RunEventKind,
    pub stage: String,
    pub state: RunEventState,
    pub counts: RunCounts,
    /// RFC 3339, the same text a JSON-serialised `Date` gives.
    pub started_at: String,
    pub finished_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub args: Option<Map<String, Value>>,
}

pub fn now() -> String {
    OffsetDateTime::now_utc().format(&Rfc3339).unwrap_or_default()
}

/// The contract wants a record; a tool that takes a bare value is kept under `value`.
fn args_object(input: Value) -> Map<String, Value> {
    match input {
        Value::Object(map) => map,
        Value::Null => Map::new(),
        other => Map::from_iter([("value".to_owned(), other)]),
    }
}

fn finished(state: RunEventState) -> bool {
    matches!(state, RunEventState::Succeeded | RunEventState::Failed)
}

fn step_counts(state: RunEventState) -> RunCounts {
    let done = u32::from(finished(state));
    RunCounts { done, total: 1, passed: None, failed: None }
}

// ---- run log ---------------------------------------------------------------------------------------------------

pub fn init(db: &Connection) -> Result<(), String> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS run_log (
            seq INTEGER PRIMARY KEY AUTOINCREMENT,
            root_id TEXT NOT NULL,
            run_id TEXT NOT NULL,
            event TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS run_log_root ON run_log (root_id, seq);",
    )
    .map_err(|error| error.to_string())
}

pub fn append(db: &Connection, root_id: &str, event: &RunEvent) -> Result<(), String> {
    let json = serde_json::to_string(event).map_err(|error| error.to_string())?;
    db.execute(
        "INSERT INTO run_log (root_id, run_id, event) VALUES (?1, ?2, ?3)",
        params![root_id, event.run_id, json],
    )
    .map(|_| ())
    .map_err(|error| error.to_string())
}

/// Every event of one run in the order it was written, for replay.
pub fn replay(db: &Connection, root_id: &str) -> Result<Vec<RunEvent>, String> {
    let mut statement = db
        .prepare("SELECT event FROM run_log WHERE root_id = ?1 ORDER BY seq")
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map([root_id], |row| row.get::<_, String>(0))
        .map_err(|error| error.to_string())?;
    let mut events = Vec::new();
    for row in rows {
        let json = row.map_err(|error| error.to_string())?;
        events.push(serde_json::from_str(&json).map_err(|error| error.to_string())?);
    }
    Ok(events)
}

// ---- live sink -------------------------------------------------------------------------------------------------

struct Sink {
    database: PathBuf,
    emit: Box<dyn Fn(&RunEvent) + Send + Sync>,
}

static SINK: OnceLock<Sink> = OnceLock::new();

/// Called once from the app setup, with the webview emitter. Before this (and in the `--authoring-tools`
/// process) events are dropped: nothing is watching.
pub fn install(database: PathBuf, emit: impl Fn(&RunEvent) + Send + Sync + 'static) {
    let _ = SINK.set(Sink { database, emit: Box::new(emit) });
}

/// Appends then emits. A log failure must not fail the tutor's run, so it is reported and the event still goes out.
pub fn publish(root_id: &str, event: &RunEvent) {
    let Some(sink) = SINK.get() else { return };
    let logged = Connection::open(&sink.database)
        .map_err(|error| error.to_string())
        .and_then(|db| {
            db.busy_timeout(std::time::Duration::from_secs(5)).map_err(|error| error.to_string())?;
            append(&db, root_id, event)
        });
    if let Err(error) = logged {
        eprintln!("tutorio: could not write the run log: {error}");
    }
    (sink.emit)(event);
}

// ---- scopes ----------------------------------------------------------------------------------------------------

#[derive(Clone)]
pub struct Scope {
    pub root: String,
    pub parent: String,
    /// The lead session that last finished under this run, shared by every scope of the run. A checker reviews
    /// what that lead wrote, so it nests under it instead of beside it.
    lead: Arc<Mutex<Option<String>>>,
}

impl Scope {
    fn last_lead(&self) -> Option<String> {
        self.lead.lock().ok().and_then(|lead| lead.clone())
    }
}

/// How a step relates to the lead session it may review.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Role {
    Plain,
    /// An authoring session: later checkers nest under it.
    Lead,
    /// A reviewing session: nests under the latest lead of the run when there is one.
    Checker,
}

tokio::task_local! {
    static SCOPE: Scope;
}

pub fn current() -> Option<Scope> {
    SCOPE.try_with(Clone::clone).ok()
}

fn new_id(prefix: &str) -> String {
    format!("{prefix}-{}", contracts::EventId::new())
}

fn step(run_id: &str, parent: Option<&str>, stage: &str, state: RunEventState, started_at: &str) -> RunEvent {
    RunEvent {
        run_id: run_id.to_owned(),
        parent_id: parent.map(str::to_owned),
        kind: RunEventKind::Step,
        stage: stage.to_owned(),
        state,
        counts: step_counts(state),
        started_at: started_at.to_owned(),
        finished_at: finished(state).then(now),
        tool_name: None,
        args: None,
    }
}

/// Runs `work` as one step. Inside an existing scope the step nests under it; otherwise it starts a new run.
/// Returns the work's result unchanged.
pub async fn within<T, E>(stage: &str, work: impl std::future::Future<Output = Result<T, E>>) -> Result<T, E> {
    run_step(stage, Role::Plain, work).await
}

/// Like `within`, for the session that authors the work. Checkers that run after it nest under it.
pub async fn within_lead<T, E>(stage: &str, work: impl std::future::Future<Output = Result<T, E>>) -> Result<T, E> {
    run_step(stage, Role::Lead, work).await
}

/// Like `within`, for a session that checks the latest lead's work: it nests under that lead's session. With no
/// lead yet in the run (a reviewer of the learner's own work) it stays beside its siblings.
pub async fn within_checker<T, E>(stage: &str, work: impl std::future::Future<Output = Result<T, E>>) -> Result<T, E> {
    run_step(stage, Role::Checker, work).await
}

/// The run id a new step nests under: the enclosing step, or for a checker the latest lead's session.
fn parent_for(outer: Option<&Scope>, role: Role) -> Option<String> {
    let scope = outer?;
    let lead = if role == Role::Checker { scope.last_lead() } else { None };
    Some(lead.unwrap_or_else(|| scope.parent.clone()))
}

async fn run_step<T, E>(
    stage: &str,
    role: Role,
    work: impl std::future::Future<Output = Result<T, E>>,
) -> Result<T, E> {
    let outer = current();
    let lead = outer.as_ref().map(|scope| scope.lead.clone()).unwrap_or_default();
    let parent = parent_for(outer.as_ref(), role);
    let root = outer.as_ref().map_or_else(|| new_id("run"), |scope| scope.root.clone());
    let id = if parent.is_none() { root.clone() } else { new_id("step") };
    let started = now();
    publish(&root, &step(&id, parent.as_deref(), stage, RunEventState::Running, &started));
    let scope = Scope { root: root.clone(), parent: id.clone(), lead: lead.clone() };
    let result = SCOPE.scope(scope, work).await;
    if role == Role::Lead
        && let Ok(mut latest) = lead.lock()
    {
        *latest = Some(id.clone());
    }
    let state = if result.is_ok() { RunEventState::Succeeded } else { RunEventState::Failed };
    publish(&root, &step(&id, parent.as_deref(), stage, state, &started));
    result
}

// ---- stream parsing --------------------------------------------------------------------------------------------

/// What one stream line says about a tool call, independent of the agent that said it.
#[derive(Debug, Clone, PartialEq)]
pub enum Signal {
    Start { id: String, name: String, args: Value },
    #[allow(dead_code, reason = "only the ACP parser emits it, and nothing feeds that yet")]
    Running { id: String },
    End { id: String, ok: bool },
}

/// Claude Code `--output-format stream-json`: `tool_use` blocks in assistant messages, `tool_result` blocks in
/// the user message that follows. Lines that are not JSON or carry neither block give no signals.
pub fn parse_claude_line(line: &str) -> Vec<Signal> {
    let Ok(message) = serde_json::from_str::<Value>(line) else { return Vec::new() };
    let Some(blocks) = message["message"]["content"].as_array() else { return Vec::new() };
    blocks
        .iter()
        .filter_map(|block| match block["type"].as_str()? {
            "tool_use" => Some(Signal::Start {
                id: block["id"].as_str()?.to_owned(),
                name: block["name"].as_str()?.to_owned(),
                args: block["input"].clone(),
            }),
            "tool_result" => Some(Signal::End {
                id: block["tool_use_id"].as_str()?.to_owned(),
                ok: !block["is_error"].as_bool().unwrap_or(false),
            }),
            _ => None,
        })
        .collect()
}

/// ACP `session/update` payload (the `update` object): `tool_call`, then `tool_call_update` until `completed` or
/// `failed`. A later update may omit the title, so the first one's is remembered in `titles`.
#[allow(dead_code, reason = "no ACP client feeds it yet; kept with its tests for when one does")]
pub fn parse_acp_update(update: &Value, titles: &mut HashMap<String, String>) -> Vec<Signal> {
    let kind = update["sessionUpdate"].as_str().unwrap_or("");
    if kind != "tool_call" && kind != "tool_call_update" {
        return Vec::new();
    }
    let Some(id) = update["toolCallId"].as_str() else { return Vec::new() };
    if let Some(title) = update["title"].as_str() {
        titles.insert(id.to_owned(), title.to_owned());
    }
    // A bare `tool_call` with no status is pending by definition.
    let status = update["status"].as_str().unwrap_or(if kind == "tool_call" { "pending" } else { "" });
    let id = id.to_owned();
    match status {
        "pending" => vec![Signal::Start {
            name: titles.get(&id).cloned().unwrap_or_else(|| "tool".into()),
            args: update["rawInput"].clone(),
            id,
        }],
        "in_progress" => vec![Signal::Running { id }],
        "completed" => vec![Signal::End { id, ok: true }],
        "failed" => vec![Signal::End { id, ok: false }],
        _ => Vec::new(),
    }
}

/// The last `result` line of a Claude stream, which is the shape `claude::parse_solver_output` reads.
pub fn claude_result_line(raw: &str) -> Option<&str> {
    raw.lines().rev().find(|line| serde_json::from_str::<Value>(line).is_ok_and(|v| v["type"] == "result"))
}

struct OpenCall {
    name: String,
    args: Option<Map<String, Value>>,
    started_at: String,
}

/// Turns signals into events for one agent session: a `pending` event when a tool is requested, then
/// `succeeded` or `failed` when its result arrives, with the same `runId` and `startedAt`.
pub struct ToolTracker {
    session: String,
    open: HashMap<String, OpenCall>,
}

impl ToolTracker {
    /// `session` is the agent session's own run id; every tool call nests under it.
    pub fn new(session: &str) -> Self {
        Self { session: session.to_owned(), open: HashMap::new() }
    }

    fn event(&self, id: &str, call: &OpenCall, state: RunEventState) -> RunEvent {
        RunEvent {
            run_id: format!("{}:{id}", self.session),
            parent_id: Some(self.session.clone()),
            kind: RunEventKind::Tool,
            stage: "tool_call".into(),
            state,
            counts: step_counts(state),
            started_at: call.started_at.clone(),
            finished_at: finished(state).then(now),
            tool_name: Some(call.name.clone()),
            args: call.args.clone(),
        }
    }

    pub fn apply(&mut self, signal: Signal) -> Vec<RunEvent> {
        match signal {
            Signal::Start { id, name, args } => {
                if name.starts_with(AUTHORING_PREFIX) || self.open.contains_key(&id) {
                    return Vec::new();
                }
                let call = OpenCall { name, args: Some(args_object(args)), started_at: now() };
                let event = self.event(&id, &call, RunEventState::Pending);
                self.open.insert(id, call);
                vec![event]
            }
            Signal::Running { id } => {
                self.open.get(&id).map(|call| self.event(&id, call, RunEventState::Running)).into_iter().collect()
            }
            Signal::End { id, ok } => {
                let state = if ok { RunEventState::Succeeded } else { RunEventState::Failed };
                self.open.remove(&id).map(|call| self.event(&id, &call, state)).into_iter().collect()
            }
        }
    }

    /// A session that ends with calls still open (a crash, a timeout) must not leave them pending in the log.
    pub fn fail_open(&mut self) -> Vec<RunEvent> {
        let open: Vec<_> = self.open.drain().collect();
        open.iter().map(|(id, call)| self.event(id, call, RunEventState::Failed)).collect()
    }
}

// ---- authoring server side -------------------------------------------------------------------------------------

/// Written by the `--authoring-tools` process, which has no webview: it appends events as JSON lines to a file the
/// desktop process follows. Each `tools/call` gets a `pending` line when it arrives and `succeeded`/`failed` after.
pub struct CallLog<'a> {
    out: &'a mut dyn Write,
    parent: Option<String>,
    calls: u32,
}

pub struct OpenAuthoringCall {
    event: RunEvent,
}

impl<'a> CallLog<'a> {
    pub fn new(out: &'a mut dyn Write, parent: Option<String>) -> Self {
        Self { out, parent, calls: 0 }
    }

    fn write(&mut self, event: &RunEvent) {
        // The log is an observer: a full disk must not turn a good tool call into a failed one.
        if let Ok(line) = serde_json::to_string(event) {
            let _ = writeln!(self.out, "{line}").and_then(|()| self.out.flush());
        }
    }

    pub fn begin(&mut self, name: &str, args: &Value) -> OpenAuthoringCall {
        self.calls += 1;
        let prefix = self.parent.as_deref().unwrap_or("authoring");
        let event = RunEvent {
            run_id: format!("{prefix}:authoring-{}", self.calls),
            parent_id: self.parent.clone(),
            kind: RunEventKind::Tool,
            stage: "tool_call".into(),
            state: RunEventState::Pending,
            counts: step_counts(RunEventState::Pending),
            started_at: now(),
            finished_at: None,
            tool_name: Some(name.to_owned()),
            args: Some(args_object(args.clone())),
        };
        self.write(&event);
        OpenAuthoringCall { event }
    }

    pub fn end(&mut self, call: OpenAuthoringCall, ok: bool) {
        let mut event = call.event;
        event.state = if ok { RunEventState::Succeeded } else { RunEventState::Failed };
        event.counts = step_counts(event.state);
        event.finished_at = Some(now());
        self.write(&event);
    }
}

/// Follows the authoring events file while the agent runs, handing back only whole new lines.
pub struct FileTail {
    path: PathBuf,
    offset: u64,
    partial: String,
}

impl FileTail {
    pub fn new(path: PathBuf) -> Self {
        Self { path, offset: 0, partial: String::new() }
    }

    pub fn drain(&mut self) -> Vec<RunEvent> {
        let Ok(mut file) = std::fs::File::open(&self.path) else { return Vec::new() };
        if file.seek(SeekFrom::Start(self.offset)).is_err() {
            return Vec::new();
        }
        let mut fresh = String::new();
        // Lossy-free read: the server writes UTF-8 JSON, and a half-written tail is held in `partial`.
        let Ok(read) = file.read_to_string(&mut fresh) else { return Vec::new() };
        self.offset += read as u64;
        self.partial.push_str(&fresh);
        let Some(end) = self.partial.rfind('\n') else { return Vec::new() };
        let complete: String = self.partial.drain(..=end).collect();
        complete.lines().filter_map(|line| serde_json::from_str(line).ok()).collect()
    }
}

/// Wraps one agent session: parses its stdout lines as they arrive and publishes the events.
pub struct SessionObserver {
    root: String,
    tracker: ToolTracker,
    tail: Option<FileTail>,
    partial: String,
}

impl SessionObserver {
    pub fn new(scope: &Scope, session: &str, authoring_events: Option<PathBuf>) -> Self {
        Self {
            root: scope.root.clone(),
            tracker: ToolTracker::new(session),
            tail: authoring_events.map(FileTail::new),
            partial: String::new(),
        }
    }

    /// Feed a chunk of stdout; whole lines are parsed, a split line waits for its rest.
    pub fn feed(&mut self, chunk: &[u8]) {
        self.partial.push_str(&String::from_utf8_lossy(chunk));
        while let Some(end) = self.partial.find('\n') {
            let line: String = self.partial.drain(..=end).collect();
            for signal in parse_claude_line(line.trim()) {
                for event in self.tracker.apply(signal) {
                    publish(&self.root, &event);
                }
            }
        }
        self.drain_authoring();
    }

    fn drain_authoring(&mut self) {
        if let Some(tail) = self.tail.as_mut() {
            for event in tail.drain() {
                publish(&self.root, &event);
            }
        }
    }

    pub fn finish(&mut self) {
        self.drain_authoring();
        for event in self.tracker.fail_open() {
            publish(&self.root, &event);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // Recorded from `claude -p --output-format stream-json --verbose` (ids shortened).
    const CLAUDE_STREAM: &[&str] = &[
        r#"{"type":"system","subtype":"init","session_id":"s1","tools":["mcp__tutorio__set_roadmap"]}"#,
        r#"{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"Planning."},{"type":"tool_use","id":"toolu_01A","name":"mcp__tutorio__set_roadmap","input":{"topics":[{"title":"Limits"}]}}]}}"#,
        r#"{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_01A","content":"Structured draft accepted."}]}}"#,
        r#"{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"toolu_01B","name":"view_attached_images","input":{}}]}}"#,
        r#"{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_01B","is_error":true,"content":"no images"}]}}"#,
        r#"{"type":"result","subtype":"success","is_error":false,"result":"Done.","session_id":"s1"}"#,
    ];

    // Recorded ACP `session/update` payloads.
    const ACP_UPDATES: &[&str] = &[
        r#"{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"Checking"}}"#,
        r#"{"sessionUpdate":"tool_call","toolCallId":"call_1","title":"Read file","kind":"read","status":"pending","rawInput":{"path":"notes.md"}}"#,
        r#"{"sessionUpdate":"tool_call_update","toolCallId":"call_1","status":"in_progress"}"#,
        r#"{"sessionUpdate":"tool_call_update","toolCallId":"call_1","status":"completed"}"#,
        r#"{"sessionUpdate":"tool_call","toolCallId":"call_2","title":"Run tests","status":"pending"}"#,
        r#"{"sessionUpdate":"tool_call_update","toolCallId":"call_2","status":"failed"}"#,
    ];

    fn sample(state: RunEventState) -> RunEvent {
        RunEvent {
            run_id: "r1:t1".into(),
            parent_id: Some("r1".into()),
            kind: RunEventKind::Tool,
            stage: "tool_call".into(),
            state,
            counts: RunCounts { done: 0, total: 1, passed: None, failed: None },
            started_at: "2026-01-01T00:00:00Z".into(),
            finished_at: None,
            tool_name: Some("create_note".into()),
            args: Some(args_object(serde_json::json!({"title": "Limits"}))),
        }
    }

    #[test]
    fn serialises_to_the_core_contract_shape() {
        let json = serde_json::to_value(sample(RunEventState::Pending)).unwrap();
        assert_eq!(
            json,
            serde_json::json!({
                "runId": "r1:t1", "parentId": "r1", "kind": "tool", "stage": "tool_call", "state": "pending",
                "counts": {"done": 0, "total": 1}, "startedAt": "2026-01-01T00:00:00Z", "finishedAt": null,
                "toolName": "create_note", "args": {"title": "Limits"}
            })
        );
        // A web-shaped event has neither Dev Mode field, and a top-level step has a null parent.
        let mut plain = sample(RunEventState::Running);
        (plain.tool_name, plain.args, plain.parent_id) = (None, None, None);
        let json = serde_json::to_value(plain).unwrap();
        assert!(json.get("toolName").is_none() && json.get("args").is_none());
        assert_eq!(json["parentId"], Value::Null);
    }

    #[test]
    fn claude_stream_gives_pending_then_result_per_tool() {
        let mut tracker = ToolTracker::new("agent-1");
        let events: Vec<_> = CLAUDE_STREAM
            .iter()
            .flat_map(|line| parse_claude_line(line))
            .flat_map(|signal| tracker.apply(signal))
            .collect();
        // The authoring tool is reported by the authoring server, so only the second call shows here.
        let states: Vec<_> = events.iter().map(|e| (e.tool_name.as_deref().unwrap(), e.state)).collect();
        assert_eq!(
            states,
            [("view_attached_images", RunEventState::Pending), ("view_attached_images", RunEventState::Failed)]
        );
        assert_eq!(events[0].run_id, events[1].run_id);
        assert_eq!(events[0].started_at, events[1].started_at);
        assert_eq!(events[0].parent_id.as_deref(), Some("agent-1"));
        assert!(events[0].finished_at.is_none() && events[1].finished_at.is_some());
        assert_eq!(claude_result_line(&CLAUDE_STREAM.join("\n")), Some(CLAUDE_STREAM[5]));
    }

    #[test]
    fn claude_tool_use_carries_name_and_args() {
        let signals = parse_claude_line(CLAUDE_STREAM[1]);
        assert_eq!(
            signals,
            [Signal::Start {
                id: "toolu_01A".into(),
                name: "mcp__tutorio__set_roadmap".into(),
                args: serde_json::json!({"topics": [{"title": "Limits"}]}),
            }]
        );
        assert!(parse_claude_line("not json").is_empty());
        assert!(parse_claude_line(CLAUDE_STREAM[0]).is_empty());
    }

    #[test]
    fn acp_updates_become_pending_running_and_final_states() {
        let mut titles = HashMap::new();
        let mut tracker = ToolTracker::new("acp-1");
        let events: Vec<_> = ACP_UPDATES
            .iter()
            .flat_map(|raw| parse_acp_update(&serde_json::from_str(raw).unwrap(), &mut titles))
            .flat_map(|signal| tracker.apply(signal))
            .map(|e| (e.tool_name.unwrap(), e.state))
            .collect();
        assert_eq!(
            events,
            [
                ("Read file".to_owned(), RunEventState::Pending),
                ("Read file".to_owned(), RunEventState::Running),
                ("Read file".to_owned(), RunEventState::Succeeded),
                ("Run tests".to_owned(), RunEventState::Pending),
                ("Run tests".to_owned(), RunEventState::Failed),
            ]
        );
    }

    #[test]
    fn calls_left_open_are_failed_not_left_pending() {
        let mut tracker = ToolTracker::new("s");
        tracker.apply(Signal::Start { id: "a".into(), name: "x".into(), args: Value::Null });
        let closed = tracker.fail_open();
        assert_eq!((closed.len(), closed[0].state), (1, RunEventState::Failed));
        assert!(tracker.fail_open().is_empty());
    }

    #[test]
    fn call_log_writes_pending_then_outcome_lines() {
        let mut out = Vec::new();
        let mut log = CallLog::new(&mut out, Some("agent-1".into()));
        let open = log.begin("create_note", &serde_json::json!({"title": "Limits"}));
        log.end(open, false);
        let lines: Vec<RunEvent> =
            String::from_utf8(out).unwrap().lines().map(|l| serde_json::from_str(l).unwrap()).collect();
        assert_eq!((lines[0].state, lines[1].state), (RunEventState::Pending, RunEventState::Failed));
        assert_eq!(lines[1].tool_name.as_deref(), Some("create_note"));
        assert_eq!(lines[1].parent_id.as_deref(), Some("agent-1"));
    }

    #[test]
    fn run_log_replays_one_run_in_order() {
        let db = Connection::open_in_memory().unwrap();
        init(&db).unwrap();
        append(&db, "root-a", &sample(RunEventState::Pending)).unwrap();
        append(&db, "root-b", &sample(RunEventState::Pending)).unwrap();
        append(&db, "root-a", &sample(RunEventState::Succeeded)).unwrap();
        let replayed = replay(&db, "root-a").unwrap();
        let states: Vec<_> = replayed.iter().map(|e| e.state).collect();
        assert_eq!(states, [RunEventState::Pending, RunEventState::Succeeded]);
        assert_eq!(replayed[0].args, sample(RunEventState::Pending).args);
        assert!(replay(&db, "missing").unwrap().is_empty());
    }

    #[test]
    fn checker_session_nests_under_the_run_through_parent_id() {
        let runtime = tokio::runtime::Builder::new_current_thread().build().unwrap();
        runtime.block_on(async {
            let outer = within::<_, String>("generate_assessment", async {
                let lead = current().unwrap();
                let nested = within::<_, String>("agent:checker", async { Ok(current().unwrap()) }).await.unwrap();
                assert_eq!(nested.root, lead.root);
                assert_ne!(nested.parent, lead.parent);
                Ok(lead)
            })
            .await
            .unwrap();
            assert_eq!(outer.root, outer.parent, "the top-level step is the run itself");
        });
    }

    #[test]
    fn checker_nests_under_the_lead_it_checks_and_beside_the_run_without_one() {
        let runtime = tokio::runtime::Builder::new_current_thread().build().unwrap();
        runtime.block_on(async {
            within::<_, String>("generate_assessment", async {
                let run = current().unwrap();
                // No lead has run yet: a checker is a child of the run, like any sibling step.
                assert_eq!(parent_for(Some(&run), Role::Checker), Some(run.parent.clone()));
                let lead_session = within_lead::<_, String>("lead:b", async { Ok(current().unwrap().parent) }).await?;
                let after = current().unwrap();
                assert_eq!(parent_for(Some(&after), Role::Checker), Some(lead_session.clone()));
                // Everything that is not a checker still nests under the enclosing step.
                assert_eq!(parent_for(Some(&after), Role::Plain), Some(after.parent.clone()));
                // A checker run from inside another step still finds the run's lead.
                within::<_, String>("other", async {
                    assert_eq!(parent_for(current().as_ref(), Role::Checker), Some(lead_session.clone()));
                    Ok(())
                })
                .await
            })
            .await
            .unwrap();
            assert_eq!(parent_for(None, Role::Checker), None);
        });
    }

    #[test]
    fn file_tail_returns_only_whole_new_lines() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("tutorio-run-events.jsonl");
        let mut log = std::fs::File::create(&path).unwrap();
        let mut tail = FileTail::new(path.clone());
        assert!(tail.drain().is_empty());
        let line = serde_json::to_string(&sample(RunEventState::Pending)).unwrap();
        let (head, rest) = line.split_at(20);
        write!(log, "{head}").unwrap();
        assert!(tail.drain().is_empty(), "half a line waits");
        writeln!(log, "{rest}").unwrap();
        assert_eq!(tail.drain().len(), 1);
        assert!(tail.drain().is_empty());
    }
}

//! Dev Mode run events (D-39, A-012): one event per agent step, mirrored from `packages/core/src/run-event.ts`.
//!
//! Field names and value sets match that contract, so the same React island can render web and desktop runs.
//! Events go to the webview as `tutorio:run-event` and are appended to the `run_log` table, so a reopened run
//! replays its trace through the `run_log` command. Unlike web events, these carry `toolName` and `args`.

use std::collections::HashMap;
use std::future::Future;
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::PathBuf;
use std::pin::Pin;
use std::sync::{Arc, Mutex, OnceLock};

use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use time::{OffsetDateTime, format_description::well_known::Rfc3339};

/// Webview event name the Run pane (A-013) listens to.
pub const EVENT_NAME: &str = "tutorio:run-event";
/// The authoring MCP tools are reported by the authoring server itself (with real timings), so the stream
/// parser skips them rather than emit each call twice. A vision-only session has no such reporter, so it keeps them.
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

/// Tool args reach the run log and the webview, so secrets and bulk are stripped first.
const REDACTED: &str = "[redacted]";
const MAX_ARG_VALUE_BYTES: usize = 2048;
const MAX_ARGS_BYTES: usize = 8192;
const MAX_ARGS_DEPTH: usize = 12;
/// Field-name fragments that mark a value as secret. Substring and case-insensitive on purpose: wrongly hiding a
/// `keywords` field costs a trace detail, missing a `x-api-key` leaks a credential.
const SECRET_FIELDS: &[&str] = &["key", "token", "secret", "password", "passwd", "authorization", "cookie", "credential"];
/// Prefixes of well-known credential formats (only counted when long enough to be a real one).
const KEY_PREFIXES: &[&str] = &["sk-", "ghp_", "gho_", "ghs_", "xoxb-", "xoxp-", "AIza", "AKIA"];

fn secret_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    SECRET_FIELDS.iter().any(|fragment| lower.contains(fragment))
}

fn key_shaped(word: &str) -> bool {
    let word = word.trim_matches(|c: char| matches!(c, '"' | '\'' | '`' | ',' | ';' | '(' | ')'));
    if word.len() >= 20 && KEY_PREFIXES.iter().any(|prefix| word.starts_with(prefix)) {
        return true;
    }
    // Long opaque run of token characters with both letters and digits: a bearer token or hash, not a path or prose.
    word.len() >= 32
        && word.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '+' | '='))
        && word.chars().any(|c| c.is_ascii_digit())
        && word.chars().any(|c| c.is_ascii_alphabetic())
}

fn name_char(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-')
}

/// Where an unquoted value ends: whitespace, or a character that closes the value in a URL query, JSON or shell text.
fn value_stop(byte: u8) -> bool {
    byte.is_ascii_whitespace() || matches!(byte, b'&' | b'"' | b'\'' | b',' | b';' | b'}' | b']' | b')' | b'`')
}

/// Auth schemes that sit between `Authorization:` and the credential, so the credential is the word after them.
const AUTH_SCHEMES: &[&str] = &["bearer", "basic", "digest", "token"];

/// The span of the secret value that follows the name `text[start..end]`, as (value start, value end, where to resume).
/// None when the name is not secret or no value follows. Values follow `=`, `:` (also after a closing quote of a JSON
/// name) or, for a `--flag`, a space. A quoted value keeps its quotes and loses its content; an unquoted one ends at
/// `value_stop`. Positions are always at ASCII bytes, so slicing the text there is safe.
fn secret_value(text: &str, start: usize, end: usize) -> Option<(usize, usize, usize)> {
    let bytes = text.as_bytes();
    if !secret_name(text[start..end].trim_start_matches('-')) {
        return None;
    }
    let mut at = end;
    // `"token":` in JSON: the name's own closing quote comes before the colon.
    if at < bytes.len() && matches!(bytes[at], b'"' | b'\'') && start > 0 && bytes[start - 1] == bytes[at] {
        at += 1;
    }
    let blank = |byte: u8| matches!(byte, b' ' | b'\t');
    let flag = bytes[start] == b'-';
    let separator = match bytes.get(at) {
        Some(&sep @ (b'=' | b':')) => {
            at += 1;
            Some(sep)
        }
        Some(&byte) if flag && blank(byte) => None,
        _ => return None,
    };
    // `: value` and `--flag value` allow blanks; `=` does not, so `a= b` stays text.
    if separator != Some(b'=') {
        while at < bytes.len() && blank(bytes[at]) {
            at += 1;
        }
    }
    let first = *bytes.get(at)?;
    if separator.is_none() && first == b'-' {
        // `--token --verbose`: the flag took no value.
        return None;
    }
    if matches!(first, b'"' | b'\'') {
        let inner = at + 1;
        let close = bytes[inner..].iter().position(|&byte| byte == first).map_or(bytes.len(), |offset| inner + offset);
        return Some((inner, close, close));
    }
    let word_end = |from: usize| bytes[from..].iter().position(|&byte| value_stop(byte)).map_or(bytes.len(), |offset| from + offset);
    let mut stop = word_end(at);
    if stop == at {
        return None;
    }
    if separator == Some(b':') && AUTH_SCHEMES.iter().any(|scheme| text[at..stop].eq_ignore_ascii_case(scheme)) {
        let mut next = stop;
        while next < bytes.len() && blank(bytes[next]) {
            next += 1;
        }
        if next > stop && word_end(next) > next {
            stop = word_end(next);
        }
    }
    Some((at, stop, stop))
}

/// Replaces secrets in free text in one pass over the bytes: the whole value after a secret-named `NAME=`, `NAME:` or
/// `--name value` (the name stays so the trace still says what was set), the word after `Bearer`, and key-shaped words.
fn redact_text(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = String::with_capacity(text.len());
    // Text before this offset is already in `out`; everything from it on is copied as is unless redacted.
    let mut copied = 0;
    let mut at = 0;
    let mut after_bearer = false;
    while at < bytes.len() {
        let byte = bytes[at];
        if byte.is_ascii_whitespace() {
            at += 1;
            continue;
        }
        if at == 0 || bytes[at - 1].is_ascii_whitespace() {
            let end = bytes[at..].iter().position(u8::is_ascii_whitespace).map_or(bytes.len(), |offset| at + offset);
            if after_bearer || key_shaped(&text[at..end]) {
                out.push_str(&text[copied..at]);
                out.push_str(REDACTED);
                copied = end;
                at = end;
                after_bearer = false;
                continue;
            }
            after_bearer = text[at..end].eq_ignore_ascii_case("bearer");
        }
        if name_char(byte) && (at == 0 || !name_char(bytes[at - 1])) {
            let end = bytes[at..].iter().position(|&b| !name_char(b)).map_or(bytes.len(), |offset| at + offset);
            if let Some((value, value_end, resume)) = secret_value(text, at, end) {
                out.push_str(&text[copied..value]);
                out.push_str(REDACTED);
                copied = value_end;
                at = resume;
            } else {
                at = end;
            }
            continue;
        }
        at += 1;
    }
    out.push_str(&text[copied..]);
    out
}

fn truncate_bytes(text: &str, max: usize) -> String {
    if text.len() <= max {
        return text.to_owned();
    }
    let mut cut = max;
    while !text.is_char_boundary(cut) {
        cut -= 1;
    }
    format!("{}…[truncated {} bytes]", &text[..cut], text.len() - cut)
}

fn redact_value(value: Value, depth: usize) -> Value {
    if depth > MAX_ARGS_DEPTH {
        return Value::String("[truncated: too deep]".into());
    }
    match value {
        Value::String(text) => Value::String(truncate_bytes(&redact_text(&text), MAX_ARG_VALUE_BYTES)),
        Value::Array(items) => Value::Array(items.into_iter().map(|item| redact_value(item, depth + 1)).collect()),
        Value::Object(map) => Value::Object(redact_map(map, depth + 1)),
        other => other,
    }
}

fn redact_map(map: Map<String, Value>, depth: usize) -> Map<String, Value> {
    map.into_iter()
        .map(|(name, value)| {
            let value = if secret_name(&name) { Value::String(REDACTED.into()) } else { redact_value(value, depth) };
            (name, value)
        })
        .collect()
}

/// The one gate every tool's args pass before the log or the webview: secrets replaced, each string and the whole
/// object capped.
fn safe_args(input: Value) -> Map<String, Value> {
    let args = redact_map(args_object(input), 0);
    match serde_json::to_string(&args) {
        Ok(json) if json.len() <= MAX_ARGS_BYTES => args,
        Ok(json) => Map::from_iter([("_truncated".to_owned(), Value::String(truncate_bytes(&json, MAX_ARGS_BYTES)))]),
        Err(_) => Map::new(),
    }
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

/// Ids Tutorio makes are short; anything else is a bad request, not a run.
const MAX_RUN_ID_LEN: usize = 128;
/// A run that logs more than this is replayed up to here, so one runaway run cannot flood the webview.
const MAX_REPLAY_ROWS: usize = 5000;

/// Every event of one run in the order it was written, for replay (the first `MAX_REPLAY_ROWS`). A row that cannot be
/// read is skipped and reported: one bad row must not hide the rest of the trace.
pub fn replay(db: &Connection, root_id: &str) -> Result<Vec<RunEvent>, String> {
    if root_id.is_empty() || root_id.len() > MAX_RUN_ID_LEN {
        return Err("That run id is not valid.".into());
    }
    let mut statement = db
        .prepare("SELECT event FROM run_log WHERE root_id = ?1 ORDER BY seq LIMIT ?2")
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map(params![root_id, MAX_REPLAY_ROWS as i64], |row| row.get::<_, String>(0))
        .map_err(|error| error.to_string())?;
    let mut events = Vec::new();
    for row in rows {
        match row.map_err(|error| error.to_string()).and_then(|json| serde_json::from_str(&json).map_err(|e| e.to_string())) {
            Ok(event) => events.push(event),
            Err(error) => eprintln!("tutorio: skipped an unreadable run log row: {error}"),
        }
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
    #[cfg(test)]
    CAPTURED.with(|events| events.borrow_mut().push(event.clone()));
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

#[cfg(test)]
thread_local! {
    static CAPTURED: std::cell::RefCell<Vec<RunEvent>> = const { std::cell::RefCell::new(Vec::new()) };
}

/// The events published on this thread since the last call, so a test can check how steps nest.
#[cfg(test)]
pub fn take_captured() -> Vec<RunEvent> {
    CAPTURED.with(|events| std::mem::take(&mut *events.borrow_mut()))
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

/// Records that the run in progress was stopped by a limit (A-015): a failed step under the current session, so the
/// Run pane shows the reason. Outside a run there is nothing to show it in.
pub fn limit_step(reason: &str) {
    let Some(scope) = current() else { return };
    let id = new_id("limit");
    let event = step(&id, Some(&scope.parent), reason, RunEventState::Failed, &now());
    publish(&scope.root, &event);
}

/// What the webview may record about itself: the chat pane's error boundary caught a render error, or the learner
/// stopped a reply or it timed out. Anything else is refused, so the log stays a record of runs.
pub const UI_EVENTS: [&str; 3] = ["chat_pane_error", "chat_send_stopped", "chat_send_timeout"];
const MAX_UI_DETAIL_CHARS: usize = 300;

/// Records a webview event as a run of its own: one failed step named `ui:<kind>`, with the detail cut to fit.
/// Returns the run id.
pub fn ui_event(kind: &str, detail: &str) -> Result<String, String> {
    let event = ui_step(kind, detail)?;
    publish(&event.run_id, &event);
    Ok(event.run_id)
}

fn ui_step(kind: &str, detail: &str) -> Result<RunEvent, String> {
    if !UI_EVENTS.contains(&kind) {
        return Err("That event kind is not recorded.".into());
    }
    let detail: String = detail.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(MAX_UI_DETAIL_CHARS).collect();
    let stage = if detail.is_empty() { format!("ui:{kind}") } else { format!("ui:{kind}: {detail}") };
    Ok(step(&new_id("run"), None, &stage, RunEventState::Failed, &now()))
}

/// Runs `work` as one step. Inside an existing scope the step nests under it; otherwise it starts a new run.
/// Returns the work's result unchanged.
///
/// `work` goes to the heap here, before any future holds it: an async wrapper keeps its argument and the scoped future
/// side by side, so each unboxed layer tripled the size, and a 1 MB command future overflowed the main thread (0.5.7).
pub fn within<'a, T: 'a, E: 'a>(
    stage: &str,
    work: impl Future<Output = Result<T, E>> + 'a,
) -> impl Future<Output = Result<T, E>> + 'a {
    run_step(stage.to_owned(), Role::Plain, Box::pin(work))
}

/// Like `within`, for the session that authors the work. Checkers that run after it nest under it.
pub fn within_lead<'a, T: 'a, E: 'a>(
    stage: &str,
    work: impl Future<Output = Result<T, E>> + 'a,
) -> impl Future<Output = Result<T, E>> + 'a {
    run_step(stage.to_owned(), Role::Lead, Box::pin(work))
}

/// Like `within`, for a session that checks the latest lead's work: it nests under that lead's session. With no
/// lead yet in the run (a reviewer of the learner's own work) it stays beside its siblings.
pub fn within_checker<'a, T: 'a, E: 'a>(
    stage: &str,
    work: impl Future<Output = Result<T, E>> + 'a,
) -> impl Future<Output = Result<T, E>> + 'a {
    run_step(stage.to_owned(), Role::Checker, Box::pin(work))
}

/// The run id a new step nests under: the enclosing step, or for a checker the latest lead's session.
fn parent_for(outer: Option<&Scope>, role: Role) -> Option<String> {
    let scope = outer?;
    let lead = if role == Role::Checker { scope.last_lead() } else { None };
    Some(lead.unwrap_or_else(|| scope.parent.clone()))
}

async fn run_step<T, E, F: Future<Output = Result<T, E>>>(stage: String, role: Role, work: Pin<Box<F>>) -> Result<T, E> {
    let stage = stage.as_str();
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
    /// True when the authoring server reports its own tools for this session; only then are they skipped here.
    skip_authoring: bool,
    open: HashMap<String, OpenCall>,
}

impl ToolTracker {
    /// `session` is the agent session's own run id; every tool call nests under it.
    pub fn new(session: &str, skip_authoring: bool) -> Self {
        Self { session: session.to_owned(), skip_authoring, open: HashMap::new() }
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
                if (self.skip_authoring && name.starts_with(AUTHORING_PREFIX)) || self.open.contains_key(&id) {
                    return Vec::new();
                }
                let call = OpenCall { name, args: Some(safe_args(args)), started_at: now() };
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
            args: Some(safe_args(args.clone())),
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
    /// Raw bytes of the line in progress: a chunk boundary can fall inside a multibyte character, so decoding
    /// waits for the whole line.
    partial: Vec<u8>,
}

impl SessionObserver {
    pub fn new(scope: &Scope, session: &str, authoring_events: Option<PathBuf>) -> Self {
        Self {
            root: scope.root.clone(),
            tracker: ToolTracker::new(session, authoring_events.is_some()),
            tail: authoring_events.map(FileTail::new),
            partial: Vec::new(),
        }
    }

    /// Feed a chunk of stdout; whole lines are parsed, a split line waits for its rest.
    pub fn feed(&mut self, chunk: &[u8]) {
        self.partial.extend_from_slice(chunk);
        while let Some(end) = self.partial.iter().position(|&byte| byte == b'\n') {
            let bytes: Vec<u8> = self.partial.drain(..=end).collect();
            let line = String::from_utf8_lossy(&bytes);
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

    #[test]
    fn a_ui_event_is_one_failed_top_level_step_with_its_detail_cut_to_fit() {
        let event = ui_step("chat_pane_error", &format!("TypeError:\n  boom {}", "x".repeat(1000))).unwrap();
        assert!(event.run_id.starts_with("run-"));
        assert_eq!(event.parent_id, None);
        assert_eq!(event.state, RunEventState::Failed);
        assert!(event.stage.starts_with("ui:chat_pane_error: TypeError: boom x"));
        assert_eq!(event.stage.chars().count(), "ui:chat_pane_error: ".len() + MAX_UI_DETAIL_CHARS);
        assert_eq!(ui_step("chat_send_stopped", "  ").unwrap().stage, "ui:chat_send_stopped");
        assert!(ui_step("drop table", "x").is_err());
    }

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
        let mut tracker = ToolTracker::new("agent-1", true);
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
        let mut tracker = ToolTracker::new("acp-1", false);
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
        let mut tracker = ToolTracker::new("s", false);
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

    // Fakes only: shaped like real secrets, none of them valid.
    #[test]
    fn secret_named_fields_are_redacted_at_any_depth_and_case() {
        let args = args_object(serde_json::json!({
            "Authorization": "Bearer abc", "API_KEY": "fake", "title": "Limits",
            "nested": {"Password": "hunter2", "list": [{"cookie": "a=b"}, "plain"], "ok": 1}
        }));
        let safe = safe_args(Value::Object(args));
        let json = Value::Object(safe);
        assert_eq!(json["Authorization"], REDACTED);
        assert_eq!(json["API_KEY"], REDACTED);
        assert_eq!(json["title"], "Limits");
        assert_eq!(json["nested"]["Password"], REDACTED);
        assert_eq!(json["nested"]["list"][0]["cookie"], REDACTED);
        assert_eq!(json["nested"]["list"][1], "plain");
        assert_eq!(json["nested"]["ok"], 1);
    }

    #[test]
    fn key_shaped_strings_are_redacted_inside_free_text() {
        let args = safe_args(serde_json::json!({
            "command": "curl -H x sk-ant-FAKE0123456789abcdefghij now",
            "note": "run with OPENAI_API_KEY=fakevalue and DEBUG=1",
            "header": "Bearer FAKEtokenvalue123",
            "blob": "x 0123456789abcdef0123456789abcdef0123abcd y",
            "path": "/home/learner/some/quite/long/directory/name/notes/limits-and-continuity.md",
            "prose": "Find the limit of x squared as x approaches two."
        }));
        let args = Value::Object(args);
        assert_eq!(args["command"], "curl -H x [redacted] now");
        assert_eq!(args["note"], "run with OPENAI_API_KEY=[redacted] and DEBUG=1");
        assert_eq!(args["header"], "Bearer [redacted]");
        assert_eq!(args["blob"], "x [redacted] y");
        assert_eq!(args["path"], "/home/learner/some/quite/long/directory/name/notes/limits-and-continuity.md");
        assert_eq!(args["prose"], "Find the limit of x squared as x approaches two.");
    }

    // Fakes only. Each form a command line, URL, header or embedded JSON can hide a secret in.
    #[test]
    fn secret_values_are_redacted_in_every_text_form() {
        let cases = [
            ("curl --api-key=abc123 now", "curl --api-key=[redacted] now"),
            ("run --token abc123 --verbose", "run --token [redacted] --verbose"),
            ("run --token --verbose", "run --token --verbose"),
            ("GET https://x.test/a?token=abc123&page=2", "GET https://x.test/a?token=[redacted]&page=2"),
            ("https://x.test/a?page=2&api_key=abc123", "https://x.test/a?page=2&api_key=[redacted]"),
            (r#"KEY="a b c" next"#, r#"KEY="[redacted]" next"#),
            ("KEY='a b' next", "KEY='[redacted]' next"),
            ("Authorization: Basic dXNlcjpwYXNz", "Authorization: [redacted]"),
            ("Authorization: Bearer abc123 x", "Authorization: [redacted] x"),
            (r#"body {"token":"x y","n":1}"#, r#"body {"token":"[redacted]","n":1}"#),
            (r#"{"api_key": "abc", "ok": true}"#, r#"{"api_key": "[redacted]", "ok": true}"#),
            ("X-Api-Key: abc123", "X-Api-Key: [redacted]"),
            ("password=hunter2 user=sam", "password=[redacted] user=sam"),
            (r#"KEY="unterminated value"#, r#"KEY="[redacted]"#),
        ];
        for (input, expected) in cases {
            assert_eq!(redact_text(input), expected, "input: {input}");
        }
    }

    #[test]
    fn ordinary_sentences_are_left_alone() {
        for sentence in [
            "Press the key to continue; the token count is shown in the keyboard settings.",
            "Read the secret garden chapter: it is about passwords of the heart.",
            "Use --verbose and --max-turns 5 with a=b and path=/tmp/x.",
            "Find the limit: x squared as x approaches 2, then héllo wörld ünï.",
        ] {
            assert_eq!(redact_text(sentence), sentence);
        }
    }

    #[test]
    fn long_values_and_whole_args_are_capped_with_a_marker() {
        let long = "é".repeat(5000);
        let args = Value::Object(safe_args(serde_json::json!({ "text": long })));
        let text = args["text"].as_str().unwrap();
        assert!(text.len() < MAX_ARG_VALUE_BYTES + 64 && text.contains("truncated"));
        assert!(text.starts_with("éé"), "cut on a character boundary");

        let many: Vec<_> = (0..100).map(|i| (format!("field{i}"), Value::String("v".repeat(1500)))).collect();
        let args = safe_args(Value::Object(Map::from_iter(many)));
        let size = serde_json::to_string(&args).unwrap().len();
        assert!(size <= MAX_ARGS_BYTES + 256, "{size}");
        assert!(args.contains_key("_truncated"));
    }

    #[test]
    fn tool_events_and_call_log_never_carry_raw_secrets() {
        let secret = serde_json::json!({"token": "FAKE-token-value", "q": "ok"});
        let mut tracker = ToolTracker::new("s", false);
        let event = &tracker.apply(Signal::Start { id: "a".into(), name: "fetch".into(), args: secret.clone() })[0];
        assert_eq!(event.args.as_ref().unwrap()["token"], REDACTED);
        let mut out = Vec::new();
        CallLog::new(&mut out, None).begin("fetch", &secret);
        let written = String::from_utf8(out).unwrap();
        assert!(!written.contains("FAKE-token-value") && written.contains("ok"));
    }

    #[test]
    fn vision_only_tools_are_traced_but_authoring_tools_skip_only_with_a_tail() {
        let start = |name: &str| Signal::Start { id: "a".into(), name: name.into(), args: Value::Null };
        // No authoring server reports for this session, so the stream is the only record.
        let mut vision_only = ToolTracker::new("s", false);
        assert_eq!(vision_only.apply(start("mcp__tutorio__view_attached_images")).len(), 1);
        let mut authoring = ToolTracker::new("s", true);
        assert!(authoring.apply(start("mcp__tutorio__set_roadmap")).is_empty());
        assert_eq!(authoring.apply(start("other_tool")).len(), 1);
    }

    #[test]
    fn multibyte_characters_split_across_chunks_survive() {
        let line = r#"{"type":"assistant","message":{"content":[{"type":"tool_use","id":"t","name":"x","input":{"q":"日本語"}}]}}"#;
        let bytes = format!("{line}\n").into_bytes();
        let cut = line.find('本').unwrap() + 1; // inside the 3-byte character
        let scope = Scope { root: "root".into(), parent: "p".into(), lead: Arc::default() };
        let mut observer = SessionObserver::new(&scope, "p", None);
        observer.feed(&bytes[..cut]);
        observer.feed(&bytes[cut..]);
        let open = observer.tracker.open.values().next().expect("the call was parsed");
        assert_eq!(open.args.as_ref().unwrap()["q"], "日本語");
    }

    #[test]
    fn replay_skips_bad_rows_limits_rows_and_rejects_bad_ids() {
        let db = Connection::open_in_memory().unwrap();
        init(&db).unwrap();
        append(&db, "root-a", &sample(RunEventState::Pending)).unwrap();
        db.execute("INSERT INTO run_log (root_id, run_id, event) VALUES ('root-a', 'x', 'not json')", []).unwrap();
        append(&db, "root-a", &sample(RunEventState::Succeeded)).unwrap();
        assert_eq!(replay(&db, "root-a").unwrap().len(), 2, "the malformed row is skipped, not fatal");
        assert!(replay(&db, "").is_err());
        assert!(replay(&db, &"x".repeat(MAX_RUN_ID_LEN + 1)).is_err());
        for _ in 0..MAX_REPLAY_ROWS + 5 {
            append(&db, "root-b", &sample(RunEventState::Running)).unwrap();
        }
        assert_eq!(replay(&db, "root-b").unwrap().len(), MAX_REPLAY_ROWS);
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

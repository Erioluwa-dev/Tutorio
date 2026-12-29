//! Parsers for the public parts of each CLI's line-oriented output.

use std::collections::HashMap;
use std::sync::Arc;
use serde_json::Value;

pub(crate) type Sink = Arc<dyn Fn(Event) + Send + Sync>;

tokio::task_local! {
    static SINK: Sink;
}

pub(crate) async fn within<T>(sink: Sink, future: impl Future<Output = T>) -> T {
    SINK.scope(sink, future).await
}

pub(crate) fn sink() -> Option<Sink> {
    SINK.try_with(Arc::clone).ok()
}

pub(crate) struct Dispatcher {
    sink: Sink,
    first: bool,
    pending: String,
    deadline: Option<tokio::time::Instant>,
}

impl Dispatcher {
    pub(crate) fn new(sink: Sink) -> Self {
        Self { sink, first: true, pending: String::new(), deadline: None }
    }

    pub(crate) fn deadline(&self) -> Option<tokio::time::Instant> { self.deadline }

    pub(crate) fn push(&mut self, event: Event) {
        match event {
            Event::Delta(text) if text.is_empty() => {},
            Event::Delta(text) if self.first => {
                self.first = false;
                (self.sink)(Event::Delta(text));
            }
            Event::Delta(text) => {
                if self.pending.len() + text.len() > 2048 { self.flush(); }
                if text.len() >= 2048 {
                    (self.sink)(Event::Delta(text));
                } else {
                    self.pending.push_str(&text);
                    if self.pending.len() == 2048 { self.flush(); }
                    else if self.deadline.is_none() {
                        self.deadline = Some(tokio::time::Instant::now() + std::time::Duration::from_millis(25));
                    }
                }
            }
            event => { self.flush(); (self.sink)(event); }
        }
    }

    pub(crate) fn flush(&mut self) {
        self.deadline = None;
        if !self.pending.is_empty() {
            (self.sink)(Event::Delta(std::mem::take(&mut self.pending)));
        }
    }
}

#[derive(Clone, Copy)]
pub(crate) enum Provider { Claude, Codex, OpenCode, Antigravity }

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Event {
    Status(&'static str),
    Delta(String),
    Tool { id: String, name: String, state: &'static str },
    Reset,
}

pub(crate) fn claude_has_activity(line: &str) -> bool {
    let Ok(value) = serde_json::from_str::<Value>(line) else { return !line.trim().is_empty() };
    if value.pointer("/event/delta/type").and_then(Value::as_str) == Some("text_delta")
        && value.pointer("/event/delta/text").and_then(Value::as_str).is_some_and(|s| !s.is_empty()) { return true; }
    if matches!(value.pointer("/event/content_block/type").and_then(Value::as_str), Some("tool_use" | "tool_result")) { return true; }
    if value.get("type").and_then(Value::as_str) == Some("result")
        && value.get("result").and_then(Value::as_str).is_some_and(|s| !s.is_empty()) { return true; }
    value.pointer("/message/content").and_then(Value::as_array).is_some_and(|blocks| blocks.iter().any(|block| {
        block["type"] == "tool_use" || block["type"] == "tool_result" || (block["type"] == "text" && block["text"].as_str().is_some_and(|s| !s.is_empty()))
    }))
}

pub(crate) struct Parser {
    provider: Provider,
    parts: HashMap<String, String>,
    tools: HashMap<String, String>,
}

impl Parser {
    pub(crate) fn new(provider: Provider) -> Self {
        Self { provider, parts: HashMap::new(), tools: HashMap::new() }
    }

    pub(crate) fn line(&mut self, line: &str) -> Vec<Event> {
        let Ok(value) = serde_json::from_str::<Value>(line) else { return vec![] };
        let kind = value.get("type").and_then(Value::as_str).unwrap_or("");
        let mut events = Vec::new();
        match self.provider {
            Provider::Claude => {
                if kind == "stream_event" {
                    let event = &value["event"];
                    if event.pointer("/delta/type").and_then(Value::as_str) == Some("text_delta") {
                        if let Some(text) = event.pointer("/delta/text").and_then(Value::as_str) {
                            events.push(Event::Delta(text.into()));
                        }
                    }
                    let block = &event["content_block"];
                    if block["type"] == "tool_use" {
                        if let (Some(id), Some(name)) = (block["id"].as_str(), block["name"].as_str())
                            && id.len() <= 256 && name.len() <= 256 && self.tools.len() < 128
                        {
                            self.tools.insert(id.into(), name.into());
                            events.push(Event::Tool { id: id.into(), name: name.into(), state: "running" });
                        }
                    }
                } else if kind == "user" {
                    for block in value.pointer("/message/content").and_then(Value::as_array).into_iter().flatten() {
                        if block["type"] != "tool_result" { continue; }
                        if let Some(id) = block["tool_use_id"].as_str() {
                            if let Some(name) = self.tools.remove(id) {
                                events.push(Event::Tool { id: id.into(), name, state: if block["is_error"] == true { "failed" } else { "done" } });
                            }
                        }
                    }
                }
            }
            Provider::Codex => match kind {
                "thread.started" => events.push(Event::Status("starting")),
                "turn.started" => events.push(Event::Status("thinking")),
                "item.started" | "item.updated" | "item.completed" => {
                    let item = &value["item"];
                    if kind == "item.completed" && item["type"] == "agent_message" {
                        if let Some(text) = item["text"].as_str() { events.push(Event::Delta(text.into())); }
                    } else if item["type"] == "mcp_tool_call" {
                        if let (Some(id), Some(name)) = (item["id"].as_str(), item["tool"].as_str())
                            && id.len() <= 256 && name.len() <= 256
                        {
                            let state = if kind != "item.completed" { "running" } else if item["status"] == "failed" { "failed" } else { "done" };
                            events.push(Event::Tool { id: id.into(), name: name.into(), state });
                        }
                    }
                }
                _ => {}
            },
            Provider::OpenCode if kind == "text" => {
                if let Some(text) = value.pointer("/part/text").or_else(|| value.get("text")).and_then(Value::as_str) {
                    if let Some(id) = value.pointer("/part/id").and_then(Value::as_str) {
                        let previous = self.parts.entry(id.into()).or_default();
                        if let Some(delta) = text.strip_prefix(previous.as_str()) {
                            if !delta.is_empty() { events.push(Event::Delta(delta.into())); }
                            *previous = text.into();
                        }
                    } else if !text.is_empty() { events.push(Event::Delta(text.into())); }
                }
            }
            Provider::OpenCode if kind == "tool_use" => {
                let part = &value["part"];
                if let (Some(id), Some(name)) = (part["callID"].as_str().or_else(|| part["id"].as_str()), part["tool"].as_str())
                    && id.len() <= 256 && name.len() <= 256
                {
                    let state = match part.pointer("/state/status").and_then(Value::as_str) {
                        Some("completed") => "done",
                        Some("error" | "failed") => "failed",
                        _ => "running",
                    };
                    events.push(Event::Tool { id: id.into(), name: name.into(), state });
                }
            }
            Provider::Antigravity if kind == "step_update" => {
                let step = value.get("step_update").unwrap_or(&value);
                if step["step_type"] == "agent_response" {
                    if let Some(text) = step["text_delta"].as_str() { events.push(Event::Delta(text.into())); }
                }
            }
            _ => {}
        }
        events
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn claude_output_activity_includes_full_messages_and_results() {
        assert!(claude_has_activity(r#"{"type":"stream_event","event":{"delta":{"type":"text_delta","text":"hi"}}}"#));
        assert!(claude_has_activity(r#"{"type":"assistant","message":{"content":[{"type":"tool_use","id":"x"}]}}"#));
        assert!(!claude_has_activity(r#"{"type":"assistant","message":{"content":[{"type":"thinking","thinking":"secret"}]}}"#));
    }

    #[test]
    fn claude_emits_only_partial_text_and_named_tool_steps() {
        let mut parser = Parser::new(Provider::Claude);
        assert_eq!(parser.line(r#"{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"Hello"}}}"#), vec![Event::Delta("Hello".into())]);
        assert!(parser.line(r#"{"type":"assistant","message":{"content":[{"type":"text","text":"Hello"}]}}"#).is_empty());
        assert_eq!(parser.line(r#"{"type":"stream_event","event":{"type":"content_block_start","content_block":{"type":"tool_use","id":"t1","name":"lookup"}}}"#), vec![Event::Tool { id: "t1".into(), name: "lookup".into(), state: "running" }]);
        assert_eq!(parser.line(r#"{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t1","is_error":true}]}}"#), vec![Event::Tool { id: "t1".into(), name: "lookup".into(), state: "failed" }]);
    }

    #[test]
    fn opencode_deduplicates_cumulative_parts() {
        let mut parser = Parser::new(Provider::OpenCode);
        assert_eq!(parser.line(r#"{"type":"text","part":{"id":"a","text":"Hel"}}"#), vec![Event::Delta("Hel".into())]);
        assert_eq!(parser.line(r#"{"type":"text","part":{"id":"a","text":"Hello"}}"#), vec![Event::Delta("lo".into())]);
        assert!(parser.line(r#"{"type":"text","part":{"id":"a","text":"Hello"}}"#).is_empty());
    }

    #[test]
    fn codex_ignores_reasoning_and_raw_json() {
        let mut parser = Parser::new(Provider::Codex);
        assert_eq!(parser.line(r#"{"type":"turn.started"}"#), vec![Event::Status("thinking")]);
        assert!(parser.line(r#"{"type":"item.completed","item":{"type":"reasoning","text":"secret"}}"#).is_empty());
        assert_eq!(parser.line(r#"{"type":"item.completed","item":{"type":"agent_message","text":"Answer"}}"#), vec![Event::Delta("Answer".into())]);
    }

    #[test]
    fn agy_exposes_only_agent_response_delta() {
        let mut parser = Parser::new(Provider::Antigravity);
        assert!(parser.line(r#"{"type":"step_update","step_type":"reasoning","text_delta":"secret"}"#).is_empty());
        assert_eq!(parser.line(r#"{"type":"step_update","step_type":"agent_response","text_delta":"Hi"}"#), vec![Event::Delta("Hi".into())]);
    }
}

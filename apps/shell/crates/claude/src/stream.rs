//! Maps Claude Code `--output-format stream-json` lines to `AgentEvent`s.

use std::collections::HashMap;

use contracts::{AgentEvent, ToolStatus};
use serde_json::Value;

pub struct StreamMapper {
    mcp_name: String,
    prefix: String,
    titles: HashMap<String, String>,
    /// Did text deltas arrive for the message in progress? If not (partial messages off or a
    /// short reply), the final `assistant` message supplies the text instead, never both.
    saw_delta: bool,
    session_id: Option<String>,
}

/// Events from one line, and whether the session must be abandoned.
pub struct Mapped {
    pub events: Vec<AgentEvent>,
    pub fatal: bool,
}

impl StreamMapper {
    pub fn new(mcp_name: &str) -> Self {
        Self {
            mcp_name: mcp_name.to_string(),
            prefix: format!("mcp__{mcp_name}__"),
            titles: HashMap::new(),
            saw_delta: false,
            session_id: None,
        }
    }

    fn title(&self, name: &str) -> String {
        name.strip_prefix(&self.prefix).unwrap_or(name).to_string()
    }

    pub fn map_line(&mut self, line: &str) -> Mapped {
        let ok = |events| Mapped {
            events,
            fatal: false,
        };
        let Ok(v) = serde_json::from_str::<Value>(line) else {
            tracing::debug!("claude: ignoring non-JSON stdout line");
            return ok(vec![]);
        };
        match v.get("type").and_then(Value::as_str).unwrap_or("") {
            "system" if v.get("subtype").and_then(Value::as_str) == Some("init") => {
                self.on_init(&v)
            }
            "stream_event" => ok(self.on_stream_event(&v)),
            "assistant" => ok(self.on_assistant(&v)),
            "user" => ok(self.on_user(&v)),
            "result" => ok(self.on_result(&v)),
            _ => ok(vec![]),
        }
    }

    fn on_init(&mut self, v: &Value) -> Mapped {
        let status = v
            .get("mcp_servers")
            .and_then(Value::as_array)
            .and_then(|a| {
                a.iter()
                    .find(|s| s.get("name").and_then(Value::as_str) == Some(self.mcp_name.as_str()))
            })
            .and_then(|s| s.get("status").and_then(Value::as_str))
            .map(str::to_string);
        if status.as_deref() != Some("connected") {
            let why = status.unwrap_or_else(|| "missing".to_string());
            return Mapped {
                events: vec![AgentEvent::Failed {
                    message: format!(
                        "Claude Code could not connect to the tutor tool server (status: {why}). Without it the tutor cannot work, so the session was stopped."
                    ),
                }],
                fatal: true,
            };
        }
        let sid = v
            .get("session_id")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        // Claude Code repeats `init` on later turns; announce a session once.
        if self.session_id.as_deref() == Some(sid.as_str()) {
            return Mapped {
                events: vec![],
                fatal: false,
            };
        }
        self.session_id = Some(sid.clone());
        Mapped {
            events: vec![AgentEvent::Started { session_id: sid }],
            fatal: false,
        }
    }

    fn on_stream_event(&mut self, v: &Value) -> Vec<AgentEvent> {
        let Some(ev) = v.get("event") else {
            return vec![];
        };
        if ev.get("type").and_then(Value::as_str) != Some("content_block_delta") {
            return vec![];
        }
        let Some(d) = ev.get("delta") else {
            return vec![];
        };
        match d.get("type").and_then(Value::as_str) {
            Some("text_delta") => {
                let t = d.get("text").and_then(Value::as_str).unwrap_or("");
                if t.is_empty() {
                    return vec![];
                }
                self.saw_delta = true;
                vec![AgentEvent::Text {
                    delta: t.to_string(),
                }]
            }
            Some("thinking_delta") => {
                let t = d.get("thinking").and_then(Value::as_str).unwrap_or("");
                if t.is_empty() {
                    vec![]
                } else {
                    vec![AgentEvent::Thought {
                        delta: t.to_string(),
                    }]
                }
            }
            _ => vec![],
        }
    }

    fn on_assistant(&mut self, v: &Value) -> Vec<AgentEvent> {
        let mut out = Vec::new();
        let blocks = v
            .pointer("/message/content")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        for b in &blocks {
            match b.get("type").and_then(Value::as_str) {
                Some("text") if !self.saw_delta => {
                    if let Some(t) = b
                        .get("text")
                        .and_then(Value::as_str)
                        .filter(|t| !t.is_empty())
                    {
                        out.push(AgentEvent::Text {
                            delta: t.to_string(),
                        });
                    }
                }
                Some("tool_use") => {
                    let id = b
                        .get("id")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string();
                    let title = self.title(b.get("name").and_then(Value::as_str).unwrap_or("tool"));
                    self.titles.insert(id.clone(), title.clone());
                    out.push(AgentEvent::ToolCall {
                        id,
                        title,
                        status: ToolStatus::Running,
                    });
                }
                _ => {}
            }
        }
        self.saw_delta = false;
        out
    }

    fn on_user(&mut self, v: &Value) -> Vec<AgentEvent> {
        let blocks = v
            .pointer("/message/content")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        blocks
            .iter()
            .filter(|b| b.get("type").and_then(Value::as_str) == Some("tool_result"))
            .map(|b| {
                let id = b
                    .get("tool_use_id")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                let failed = b.get("is_error").and_then(Value::as_bool).unwrap_or(false);
                let title = self
                    .titles
                    .get(&id)
                    .cloned()
                    .unwrap_or_else(|| "tool".into());
                AgentEvent::ToolCall {
                    id,
                    title,
                    status: if failed {
                        ToolStatus::Failed
                    } else {
                        ToolStatus::Completed
                    },
                }
            })
            .collect()
    }

    fn on_result(&mut self, v: &Value) -> Vec<AgentEvent> {
        let is_error = v.get("is_error").and_then(Value::as_bool).unwrap_or(false);
        let subtype = v
            .get("subtype")
            .and_then(Value::as_str)
            .unwrap_or("success");
        if is_error || subtype.starts_with("error") {
            let text = v
                .get("result")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .unwrap_or(subtype);
            return vec![AgentEvent::Failed {
                message: error_message(text),
            }];
        }
        let stop = v
            .get("stop_reason")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .unwrap_or("end_turn");
        vec![AgentEvent::TurnEnded {
            stop_reason: stop.to_string(),
            cost_usd: v.get("total_cost_usd").and_then(Value::as_f64),
        }]
    }
}

/// Add the sign-in hint when the CLI says it is not logged in.
pub fn error_message(text: &str) -> String {
    let l = text.to_ascii_lowercase();
    if l.contains("/login")
        || l.contains("not logged in")
        || l.contains("invalid api key")
        || l.contains("authentication")
    {
        format!(
            "{text}\nClaude Code is not signed in. Run `claude` once in a terminal and log in with your own account, then try again."
        )
    } else {
        text.to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn feed(m: &mut StreamMapper, lines: &[&str]) -> Vec<AgentEvent> {
        lines.iter().flat_map(|l| m.map_line(l).events).collect()
    }

    #[test]
    fn init_requires_connected_tutor_server() {
        let mut m = StreamMapper::new("tutorio");
        let bad = m.map_line(r#"{"type":"system","subtype":"init","session_id":"s","mcp_servers":[{"name":"tutorio","status":"failed"}]}"#);
        assert!(bad.fatal);
        assert!(
            matches!(&bad.events[0], AgentEvent::Failed { message } if message.contains("failed"))
        );
        let none =
            m.map_line(r#"{"type":"system","subtype":"init","session_id":"s","mcp_servers":[]}"#);
        assert!(none.fatal);
        let good = m.map_line(r#"{"type":"system","subtype":"init","session_id":"s","mcp_servers":[{"name":"tutorio","status":"connected"}]}"#);
        assert!(!good.fatal);
        assert_eq!(
            good.events,
            vec![AgentEvent::Started {
                session_id: "s".into()
            }]
        );
        // A repeated init for the same session is not announced twice.
        let again = m.map_line(r#"{"type":"system","subtype":"init","session_id":"s","mcp_servers":[{"name":"tutorio","status":"connected"}]}"#);
        assert!(again.events.is_empty());
    }

    #[test]
    fn deltas_stream_and_final_message_does_not_duplicate() {
        let mut m = StreamMapper::new("tutorio");
        let evs = feed(
            &mut m,
            &[
                r#"{"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"hmm"}}}"#,
                r#"{"type":"stream_event","event":{"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"Hi "}}}"#,
                r#"{"type":"stream_event","event":{"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"there"}}}"#,
                r#"{"type":"assistant","message":{"content":[{"type":"text","text":"Hi there"}]}}"#,
            ],
        );
        assert_eq!(
            evs,
            vec![
                AgentEvent::Thought {
                    delta: "hmm".into()
                },
                AgentEvent::Text {
                    delta: "Hi ".into()
                },
                AgentEvent::Text {
                    delta: "there".into()
                }
            ]
        );
        // With no deltas the assistant message supplies the text.
        let evs = feed(
            &mut m,
            &[r#"{"type":"assistant","message":{"content":[{"type":"text","text":"Plain"}]}}"#],
        );
        assert_eq!(
            evs,
            vec![AgentEvent::Text {
                delta: "Plain".into()
            }]
        );
    }

    #[test]
    fn tool_calls_and_results() {
        let mut m = StreamMapper::new("tutorio");
        let evs = feed(
            &mut m,
            &[
                r#"{"type":"assistant","message":{"content":[{"type":"tool_use","id":"t1","name":"mcp__tutorio__next_action","input":{}}]}}"#,
                r#"{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t1","content":"ok"}]}}"#,
                r#"{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t1","is_error":true,"content":"no"}]}}"#,
            ],
        );
        assert_eq!(
            evs,
            vec![
                AgentEvent::ToolCall {
                    id: "t1".into(),
                    title: "next_action".into(),
                    status: ToolStatus::Running
                },
                AgentEvent::ToolCall {
                    id: "t1".into(),
                    title: "next_action".into(),
                    status: ToolStatus::Completed
                },
                AgentEvent::ToolCall {
                    id: "t1".into(),
                    title: "next_action".into(),
                    status: ToolStatus::Failed
                },
            ]
        );
    }

    #[test]
    fn result_maps_to_turn_end_or_failure() {
        let mut m = StreamMapper::new("tutorio");
        let ok = feed(
            &mut m,
            &[
                r#"{"type":"result","subtype":"success","is_error":false,"result":"x","total_cost_usd":0.0123}"#,
            ],
        );
        assert_eq!(
            ok,
            vec![AgentEvent::TurnEnded {
                stop_reason: "end_turn".into(),
                cost_usd: Some(0.0123)
            }]
        );
        let bad = feed(
            &mut m,
            &[
                r#"{"type":"result","subtype":"success","is_error":true,"result":"Invalid API key · Please run /login"}"#,
            ],
        );
        assert!(
            matches!(&bad[0], AgentEvent::Failed { message } if message.contains("not signed in"))
        );
    }
}

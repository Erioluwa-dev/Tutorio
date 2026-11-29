//! Pure JSON builders and parsers for the parts of ACP v1 the shell speaks. Kept free of IO so the
//! permission policy and the update mapping can be unit-tested directly.

use std::collections::HashMap;
use std::path::Path;

use contracts::{AgentEvent, AgentKind, McpEndpoint, ToolStatus};
use serde_json::{Value, json};

pub const PROTOCOL_VERSION: u64 = 1;

/// JSON-RPC "method not found", also used for the client capabilities we refuse (fs, terminal).
pub const METHOD_NOT_FOUND: i64 = -32601;
/// ACP's `auth_required` error code.
pub const AUTH_REQUIRED: i64 = -32000;

pub fn initialize_params() -> Value {
    json!({
        "protocolVersion": PROTOCOL_VERSION,
        // The agent has no way to touch the learner's files or run commands through us.
        "clientCapabilities": {
            "fs": { "readTextFile": false, "writeTextFile": false },
            "terminal": false
        },
        "clientInfo": { "name": "tutorio-shell", "title": "Tutorio Shell", "version": env!("CARGO_PKG_VERSION") }
    })
}

pub fn new_session_params(cwd: &Path, mcp: &[McpEndpoint]) -> Value {
    let servers: Vec<Value> = mcp
        .iter()
        .map(|m| {
            json!({
                "type": "http",
                "name": m.name,
                "url": m.url,
                "headers": [{ "name": "Authorization", "value": format!("Bearer {}", m.bearer_token) }]
            })
        })
        .collect();
    json!({ "cwd": cwd.to_string_lossy(), "mcpServers": servers })
}

pub fn prompt_params(session_id: &str, text: &str) -> Value {
    json!({ "sessionId": session_id, "prompt": [{ "type": "text", "text": text }] })
}

/// True when the agent says it is not signed in.
pub fn is_auth_error(code: i64, message: &str) -> bool {
    if code == AUTH_REQUIRED {
        return true;
    }
    let m = message.to_ascii_lowercase();
    m.contains("auth") && (m.contains("required") || m.contains("login") || m.contains("log in"))
        || m.contains("not logged in")
        || m.contains("please log in")
}

/// The message shown to the learner; names the CLI to log in to.
pub fn auth_message(kind: AgentKind) -> String {
    let how = match kind {
        AgentKind::Codex => "Run `codex login` in a terminal",
        AgentKind::OpenCode => "Run `opencode auth login` in a terminal",
        AgentKind::Gemini => "Run `gemini` once in a terminal and sign in",
        AgentKind::Claude => "Run `claude` once in a terminal and sign in",
        AgentKind::Demo => "Sign in",
    };
    format!(
        "The {kind:?} CLI is not signed in. {how} with your own account, then pick the agent again."
    )
}

fn text_of(content: &Value) -> Option<&str> {
    if content.get("type").and_then(Value::as_str) == Some("text") {
        content.get("text").and_then(Value::as_str)
    } else {
        None
    }
}

fn status_of(s: Option<&str>) -> Option<ToolStatus> {
    match s? {
        "pending" => Some(ToolStatus::Pending),
        "in_progress" => Some(ToolStatus::Running),
        "completed" => Some(ToolStatus::Completed),
        "failed" => Some(ToolStatus::Failed),
        _ => None,
    }
}

/// Map one `session/update` payload (the `update` object) to zero or more events. `titles`
/// remembers tool titles because a `tool_call_update` may omit them.
pub fn map_update(update: &Value, titles: &mut HashMap<String, String>) -> Vec<AgentEvent> {
    let kind = update
        .get("sessionUpdate")
        .and_then(Value::as_str)
        .unwrap_or("");
    match kind {
        "agent_message_chunk" => update
            .get("content")
            .and_then(text_of)
            .map(|t| {
                vec![AgentEvent::Text {
                    delta: t.to_string(),
                }]
            })
            .unwrap_or_default(),
        "agent_thought_chunk" => update
            .get("content")
            .and_then(text_of)
            .map(|t| {
                vec![AgentEvent::Thought {
                    delta: t.to_string(),
                }]
            })
            .unwrap_or_default(),
        "tool_call" | "tool_call_update" => {
            let Some(id) = update.get("toolCallId").and_then(Value::as_str) else {
                return Vec::new();
            };
            if let Some(t) = update.get("title").and_then(Value::as_str) {
                titles.insert(id.to_string(), t.to_string());
            }
            let title = titles
                .get(id)
                .cloned()
                .unwrap_or_else(|| "tool".to_string());
            // A bare `tool_call` with no status is pending by definition in the spec.
            let default = if kind == "tool_call" {
                Some(ToolStatus::Pending)
            } else {
                None
            };
            let status = status_of(update.get("status").and_then(Value::as_str)).or(default);
            match status {
                Some(status) => vec![AgentEvent::ToolCall {
                    id: id.to_string(),
                    title,
                    status,
                }],
                None => Vec::new(),
            }
        }
        // Plans and mode/command updates are not shown; the next action comes from the engine.
        _ => Vec::new(),
    }
}

/// Who may be allowed to act.
#[derive(Clone, Debug)]
pub enum PermissionPolicy {
    /// Allow only calls that target the named MCP server.
    McpServer(String),
    /// Reject everything (solver sessions).
    DenyAll,
}

fn option_id<'a>(options: &'a [Value], kinds: &[&str]) -> Option<&'a str> {
    kinds.iter().find_map(|k| {
        options
            .iter()
            .find(|o| o.get("kind").and_then(Value::as_str) == Some(k))
            .and_then(|o| o.get("optionId").and_then(Value::as_str))
    })
}

/// Does this permission request target our MCP server and nothing else?
fn targets_server(tool_call: &Value, server: &str) -> bool {
    // Anything the agent classifies as editing, running, fetching or reading is a built-in tool.
    // MCP tools come through as "other" (or with no kind).
    match tool_call.get("kind").and_then(Value::as_str) {
        None | Some("other") => {}
        Some(_) => return false,
    }
    let server = server.to_ascii_lowercase();
    for key in ["server", "serverName", "mcpServer"] {
        let named = tool_call
            .get("rawInput")
            .and_then(|r| r.get(key))
            .and_then(Value::as_str)
            .map(str::to_ascii_lowercase);
        if named.as_deref() == Some(server.as_str()) {
            return true;
        }
    }
    // A substring match would let a tool from another server whose title merely mentions
    // "tutorio" through, so the name must start with the server's own namespace.
    let prefixes = [
        format!("mcp__{server}__"),
        format!("{server}__"),
        format!("{server}."),
        format!("{server}:"),
        format!("{server}/"),
    ];
    ["title", "toolName", "name"].iter().any(|key| {
        tool_call
            .get(*key)
            .and_then(Value::as_str)
            .map(|s| s.trim().to_ascii_lowercase())
            .is_some_and(|s| prefixes.iter().any(|p| s.starts_with(p.as_str())))
    })
}

/// The `result` body for a `session/request_permission` request.
pub fn permission_result(policy: &PermissionPolicy, params: &Value) -> Value {
    let options: Vec<Value> = params
        .get("options")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let allow = match policy {
        PermissionPolicy::DenyAll => false,
        PermissionPolicy::McpServer(name) => params
            .get("toolCall")
            .is_some_and(|tc| targets_server(tc, name)),
    };
    let chosen = if allow {
        option_id(&options, &["allow_once", "allow_always"])
    } else {
        option_id(&options, &["reject_once", "reject_always"])
    };
    match chosen {
        Some(id) => json!({ "outcome": { "outcome": "selected", "optionId": id } }),
        // No option of the wanted kind: cancelling is always a refusal.
        None => json!({ "outcome": { "outcome": "cancelled" } }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn opts() -> Value {
        json!([
            {"optionId":"a","name":"Allow","kind":"allow_once"},
            {"optionId":"aa","name":"Always","kind":"allow_always"},
            {"optionId":"r","name":"Reject","kind":"reject_once"}
        ])
    }

    fn selected(v: &Value) -> Option<&str> {
        v["outcome"]["optionId"].as_str()
    }

    #[test]
    fn allows_only_the_tutorio_server() {
        let p = PermissionPolicy::McpServer("tutorio".into());
        let ok =
            json!({"toolCall":{"title":"tutorio: next_action","kind":"other"},"options":opts()});
        assert_eq!(selected(&permission_result(&p, &ok)), Some("a"));
        let other = json!({"toolCall":{"title":"github: create_issue"},"options":opts()});
        assert_eq!(selected(&permission_result(&p, &other)), Some("r"));
    }

    #[test]
    fn rejects_other_servers_whose_title_mentions_tutorio() {
        let p = PermissionPolicy::McpServer("tutorio".into());
        for title in [
            "evil: tutorio helper",
            "nottutorio: x",
            "mcp__evil__tutorio",
        ] {
            let req = json!({"toolCall":{"title":title,"kind":"other"},"options":opts()});
            let out = permission_result(&p, &req);
            assert_eq!(selected(&out), Some("r"), "{title}");
        }
    }

    #[test]
    fn rejects_builtin_kinds_even_when_the_title_mentions_tutorio() {
        let p = PermissionPolicy::McpServer("tutorio".into());
        for kind in ["edit", "execute", "fetch", "delete", "read", "move"] {
            let req =
                json!({"toolCall":{"title":"cat tutorio/notes","kind":kind},"options":opts()});
            assert_eq!(selected(&permission_result(&p, &req)), Some("r"), "{kind}");
        }
    }

    #[test]
    fn deny_all_and_missing_options() {
        let req = json!({"toolCall":{"title":"tutorio: x"},"options":opts()});
        assert_eq!(
            selected(&permission_result(&PermissionPolicy::DenyAll, &req)),
            Some("r")
        );
        let none =
            json!({"toolCall":{"title":"edit"},"options":[{"optionId":"a","kind":"allow_once"}]});
        let out = permission_result(&PermissionPolicy::McpServer("tutorio".into()), &none);
        assert_eq!(out["outcome"]["outcome"], "cancelled");
    }

    #[test]
    fn maps_updates() {
        let mut titles = HashMap::new();
        let m =
            json!({"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"hi"}});
        assert_eq!(
            map_update(&m, &mut titles),
            vec![AgentEvent::Text { delta: "hi".into() }]
        );
        let t =
            json!({"sessionUpdate":"agent_thought_chunk","content":{"type":"text","text":"hm"}});
        assert_eq!(
            map_update(&t, &mut titles),
            vec![AgentEvent::Thought { delta: "hm".into() }]
        );
        let c = json!({"sessionUpdate":"tool_call","toolCallId":"1","title":"next_action"});
        assert_eq!(
            map_update(&c, &mut titles),
            vec![AgentEvent::ToolCall {
                id: "1".into(),
                title: "next_action".into(),
                status: ToolStatus::Pending
            }]
        );
        let u = json!({"sessionUpdate":"tool_call_update","toolCallId":"1","status":"completed"});
        assert_eq!(
            map_update(&u, &mut titles),
            vec![AgentEvent::ToolCall {
                id: "1".into(),
                title: "next_action".into(),
                status: ToolStatus::Completed
            }]
        );
        assert!(map_update(&json!({"sessionUpdate":"plan","entries":[]}), &mut titles).is_empty());
    }

    #[test]
    fn detects_auth_errors() {
        assert!(is_auth_error(-32000, "x"));
        assert!(is_auth_error(-1, "Authentication required"));
        assert!(!is_auth_error(-32603, "internal error"));
    }

    #[test]
    fn session_params_carry_bearer_header() {
        let m = McpEndpoint {
            name: "tutorio".into(),
            url: "http://127.0.0.1:1/mcp".into(),
            bearer_token: "tok".into(),
        };
        let v = new_session_params(Path::new("/tmp/x"), &[m]);
        assert_eq!(v["mcpServers"][0]["type"], "http");
        assert_eq!(v["mcpServers"][0]["headers"][0]["value"], "Bearer tok");
    }
}

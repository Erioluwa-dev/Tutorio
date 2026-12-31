//! Query the CLI's own picker without starting a conversation.
use super::{MODEL_COMMAND_TIMEOUT, MODEL_OUTPUT_LIMIT, unique_valid_models};
use serde_json::{Value, json};
use std::process::Stdio;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;

fn ids(reply: &Value, claude: bool) -> Option<Vec<String>> {
    let (items, key) = if claude {
        if reply["type"] != "control_response" || reply["response"]["request_id"] != "models" {
            return None;
        }
        (&reply["response"]["response"]["models"], "value")
    } else {
        if reply["id"] != 2 {
            return None;
        }
        (&reply["result"]["data"], "id")
    };
    Some(unique_valid_models(
        items
            .as_array()?
            .iter()
            .filter(|item| item["hidden"] != true)
            .filter_map(|item| item[key].as_str())
            .filter(|id| !claude || *id != "default")
            .map(str::to_owned),
    ))
}

pub(super) async fn query(agent: &str) -> Option<Vec<String>> {
    let claude = agent == "claude";
    let executable = contracts::exe::find_program(agent)?;
    let dir = tempfile::tempdir().ok()?;
    let mut command = Command::new(executable);
    if claude {
        command.args([
            "-p",
            "--input-format",
            "stream-json",
            "--output-format",
            "stream-json",
            "--verbose",
            "--no-session-persistence",
            "--strict-mcp-config",
            "--mcp-config",
            r#"{"mcpServers":{}}"#,
        ]);
    } else {
        command.arg("app-server");
    }
    #[cfg(windows)]
    command.creation_flags(0x08000000);
    let mut child = command
        .current_dir(dir.path())
        .env("PATH", contracts::exe::effective_path())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .ok()?;
    let result = tokio::time::timeout(MODEL_COMMAND_TIMEOUT, async {
        let mut input = child.stdin.take()?;
        let mut lines = BufReader::new(child.stdout.take()?.take(MODEL_OUTPUT_LIMIT as u64)).lines();
        let init = if claude {
            json!({"type":"control_request","request_id":"models","request":{"subtype":"initialize"}})
        } else {
            json!({"id":1,"method":"initialize","params":{"clientInfo":{"name":"rede","version":env!("CARGO_PKG_VERSION")}}})
        };
        input.write_all(format!("{init}\n").as_bytes()).await.ok()?;
        let mut found = Vec::new();
        while let Some(line) = lines.next_line().await.ok()? {
            let Ok(reply) = serde_json::from_str::<Value>(&line) else { continue };
            if reply.get("error").is_some() { return None; }
            if !claude && reply["id"] == 1 {
                input.write_all(b"{\"method\":\"initialized\"}\n").await.ok()?;
            } else if let Some(page) = ids(&reply, claude) {
                found.extend(page);
                if claude || !reply["result"]["nextCursor"].is_string() {
                    return Some(unique_valid_models(found));
                }
            } else { continue; }
            let request = json!({"method":"model/list","id":2,"params":{"limit":100,"cursor":reply["result"]["nextCursor"]}});
            input.write_all(format!("{request}\n").as_bytes()).await.ok()?;
        }
        None
    }).await;
    let _ = child.kill().await;
    result.ok().flatten().filter(|models| !models.is_empty())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_picker_values_leave_the_cli() {
        let claude = json!({"type":"control_response","response":{"request_id":"models","response":{
          "account":"private","models":[{"value":"default"},{"value":"opus"},{"value":"claude-opus-5-5"}]}}});
        assert_eq!(ids(&claude, true).unwrap(), ["opus", "claude-opus-5-5"]);
        let codex =
            json!({"id":2,"result":{"data":[{"id":"gpt-6-luna"},{"id":"hidden","hidden":true}]}});
        assert_eq!(ids(&codex, false).unwrap(), ["gpt-6-luna"]);
        assert!(ids(&json!({"id":1}), false).is_none());
    }
}

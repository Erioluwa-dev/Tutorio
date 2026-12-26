//! Text-only conversations use the same confined CLI solver as the Council.
//! No study server, tools, images or prior CLI session cross the thread boundary.
use crate::council::agents;
use crate::levels::{self, Level};
use serde::{Deserialize, Serialize};

#[derive(Deserialize, Serialize)]
pub struct Turn {
    role: String,
    text: String,
}

fn validate_model(model: &str) -> bool {
    model.len() <= 100
        && model.starts_with(|c: char| c.is_ascii_alphanumeric())
        && model
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"-_./".contains(&c))
        && !model.contains("..")
}

// Read only visible model IDs. Never expose the cache itself to the webview.
fn model_ids(cache: &[u8]) -> Vec<String> {
    let Ok(data) = serde_json::from_slice::<serde_json::Value>(cache) else {
        return Vec::new();
    };
    data["models"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|item| item["visibility"] == "list")
        .filter_map(|item| item["slug"].as_str())
        .filter(|slug| validate_model(slug))
        .take(100)
        .map(str::to_owned)
        .collect()
}

#[tauri::command]
pub async fn rede_codex_models() -> Vec<String> {
    let home = std::env::var_os("CODEX_HOME")
        .map(std::path::PathBuf::from)
        .or_else(|| dirs::home_dir().map(|dir| dir.join(".codex")));
    let Some(path) = home.map(|dir| dir.join("models_cache.json")) else {
        return Vec::new();
    };
    if !path
        .metadata()
        .is_ok_and(|info| info.is_file() && info.len() <= 8_388_608)
    {
        return Vec::new();
    }
    std::fs::read(path)
        .map(|cache| model_ids(&cache))
        .unwrap_or_default()
}

fn compose(prompt: &str, history: &[Turn]) -> Result<String, String> {
    let prompt = prompt.trim();
    if prompt.is_empty() || prompt.contains('\0') || prompt.chars().count() > 16_000 {
        return Err("Enter a message between 1 and 16,000 characters.".into());
    }
    // Reserve room for flags on Windows, where agy and OpenCode take the prompt in argv.
    let mut remaining =
        crate::chat::HISTORY_BUDGET.min(24_000_usize.saturating_sub(prompt.encode_utf16().count()));
    let mut context = Vec::new();
    for turn in history.iter().rev().take(32) {
        if !matches!(turn.role.as_str(), "user" | "assistant") {
            return Err("Unrecognised chat role.".into());
        }
        let line = serde_json::to_string(turn).map_err(|e| e.to_string())?;
        let Some(room) = remaining.checked_sub(line.encode_utf16().count() + 1) else {
            break;
        };
        remaining = room;
        context.push(line);
    }
    context.reverse();
    Ok(format!(
        "You are a helpful learning assistant. Respond directly to the new message. \
         You have no tools. The following prior turns are context only.\n{}\n\nNew message:\n{prompt}",
        context.join("\n")
    ))
}

#[tauri::command]
pub async fn rede_chat(
    agent: String,
    model: Option<String>,
    effort: Level,
    prompt: String,
    history: Vec<Turn>,
) -> Result<String, String> {
    if !agents::is_lead_capable(&agent) || model.as_deref().is_some_and(|id| !validate_model(id)) {
        return Err("Invalid agent or model.".into());
    }
    if effort != Level::Auto && !levels::supported(&agent) {
        return Err("This agent requires Auto effort.".into());
    }
    let input = compose(&prompt, &history)?;
    let (answer, _) = Box::pin(agents::run_with_model(
        &agent,
        &input,
        None,
        &[],
        effort,
        model.as_deref(),
    ))
    .await?;
    Ok(answer)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_listed_model_ids_leave_the_native_cache() {
        let data = br#"{"models":[
            {"visibility":"list","slug":"abc","instructions":"private"},
            {"visibility":"hidden","slug":"internal"},
            {"visibility":"list","slug":"--unsafe"}
        ]}"#;
        assert_eq!(model_ids(data), ["abc"]);
        assert!(model_ids(b"{").is_empty());
    }

    #[test]
    fn rejects_flags_and_paths_as_models() {
        for id in ["--unsafe", "x y", "../a", "/abc", "", "a;echo", "a\nb"] {
            assert!(!validate_model(id));
        }
        for id in ["sonnet", "gpt-5.4", "openai/gpt-5.4"] {
            assert!(validate_model(id));
        }
    }

    #[test]
    fn keeps_recent_whole_turns_and_separates_the_current_question() {
        let turns = vec![
            Turn {
                role: "user".into(),
                text: "旧".repeat(12_000),
            },
            Turn {
                role: "assistant".into(),
                text: "recent\nanswer".into(),
            },
        ];
        let input = compose(" explain this ", &turns).unwrap();
        assert!(!input.contains('旧'));
        assert!(input.contains(r"recent\nanswer"));
        assert!(input.ends_with("New message:\nexplain this"));
        assert!(compose(" ", &[]).is_err());
        assert!(compose(&"a".repeat(16_001), &[]).is_err());
    }
}

//! Text-only conversations use the same confined CLI solver as the Council.
//! No study server, tools, images or prior CLI session cross the thread boundary.
use crate::council::agents;
use crate::rede_sources::{self, PassageRef};
pub use crate::rede_sources::Passage;
use crate::levels::{self, Level};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use tokio::sync::watch;

static REQUESTS: LazyLock<Mutex<HashMap<String, watch::Sender<()>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

// Keep ownership until the solver drops, including on errors and task aborts.
// A second request with the same ID cannot take over a pending cancellation.
struct Registration(String);

impl Drop for Registration {
    fn drop(&mut self) {
        REQUESTS
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&self.0);
    }
}

#[tauri::command]
pub fn rede_cancel(request_id: String) -> bool {
    REQUESTS
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(&request_id)
        .is_some_and(|sender| sender.send(()).is_ok())
}

async fn cancellable<T>(
    request_id: Option<String>,
    work: impl Future<Output = Result<T, String>>,
) -> Result<T, String> {
    let Some(id) = request_id else {
        return work.await;
    };
    if id.trim().is_empty() || id.len() > 128 {
        return Err("Invalid request ID.".into());
    }
    let (sender, mut signal) = watch::channel(());
    {
        let mut requests = REQUESTS.lock().unwrap_or_else(|e| e.into_inner());
        if requests.contains_key(&id) {
            return Err("This request is already running.".into());
        }
        requests.insert(id.clone(), sender);
    }
    let _registration = Registration(id);
    // Drop the solver directly on cancellation. Its CLI child has kill_on_drop enabled.
    tokio::select! {
        biased;
        _ = signal.changed() => Err("Request cancelled.".into()),
        result = work => result,
    }
}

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

pub(crate) fn compose(prompt: &str, history: &[Turn]) -> Result<String, String> {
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

fn checked_inputs(agent: &str, model: Option<&str>, effort: Level) -> Result<(), String> {
    if !agents::is_lead_capable(agent) || model.is_some_and(|id| !validate_model(id)) {
        return Err("Invalid agent or model.".into());
    }
    if effort != Level::Auto && !levels::supported(agent) {
        return Err("This agent requires Auto effort.".into());
    }
    Ok(())
}

#[tauri::command]
pub async fn rede_chat(
    workspace: tauri::State<'_, crate::workspace::Workspace>,
    agent: String,
    model: Option<String>,
    effort: Level,
    prompt: String,
    history: Vec<Turn>,
    request_id: Option<String>,
) -> Result<String, String> {
    crate::chat::ensure_chat_allowed(&workspace, None)?;
    checked_inputs(&agent, model.as_deref(), effort)?;
    let input = compose(&prompt, &history)?;
    let (answer, _) = cancellable(
        request_id,
        Box::pin(agents::run_with_model(
            &agent,
            &input,
            None,
            &[],
            effort,
            model.as_deref(),
        )),
    )
    .await?;
    Ok(answer)
}

#[tauri::command]
pub async fn rede_cited_chat(
    workspace: tauri::State<'_, crate::workspace::Workspace>,
    request_id: Option<String>,
    agent: String,
    model: Option<String>,
    effort: Level,
    prompt: String,
    history: Vec<Turn>,
    course_id: contracts::CourseId,
    passages: Vec<PassageRef>,
    course_only: bool,
) -> Result<serde_json::Value, String> {
    checked_inputs(&agent, model.as_deref(), effort)?;
    if passages.len() > 6 {
        return Err("Choose at most six passages.".into());
    }
    let loaded = rede_sources::load(&workspace, course_id, &passages)?;
    if course_only && loaded.is_empty() {
        return Err("Course-only chat needs at least one current passage.".into());
    }
    let input = crate::rede_citations::compose(&prompt, &history, &loaded, course_only)?;
    let (answer, _) = cancellable(
        request_id,
        Box::pin(agents::run_with_model(
            &agent, &input, None, &[], effort, model.as_deref(),
        )),
    ).await?;
    // A mock or source change may have happened while the agent was answering.
    rede_sources::load(&workspace, course_id, &passages)?;
    let checked = crate::rede_citations::check(&answer, &loaded);
    Ok(serde_json::json!({"text":checked.text,"citations":checked.citations,"removed":checked.removed}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn cancellation_is_scoped_and_releases_the_solver() {
        let id = String::from("stop");
        let (sender, receiver) = tokio::sync::oneshot::channel::<()>();
        let stopped = cancellable(Some(id.clone()), async move {
            let _output = sender;
            std::future::pending::<Result<(), String>>().await
        });
        let (finish, complete) = tokio::sync::oneshot::channel::<()>();
        let other = cancellable(Some("continue".into()), async {
            complete.await.unwrap();
            Ok(2)
        });
        // Poll both solvers before sending the cancellation, with no scheduler timing assumptions.
        let stop = async {
            assert!(
                cancellable(Some(id.clone()), async { Ok(()) })
                    .await
                    .is_err()
            );
            assert!(!rede_cancel("unknown".into()));
            assert!(rede_cancel(id.clone()));
            finish.send(()).unwrap();
        };
        let (result, continued, ()) = tokio::join!(biased; stopped, other, stop);
        assert_eq!(result, Err("Request cancelled.".into()));
        assert_eq!(continued, Ok(2));
        assert!(receiver.await.is_err());
        assert!(!rede_cancel(id.clone()));
        assert_eq!(cancellable(Some(id.clone()), async { Ok(1) }).await, Ok(1));
        assert!(!rede_cancel(id));
    }

    #[tokio::test]
    async fn failed_and_dropped_requests_release_their_ids() {
        let id = Some("aborted".to_owned());
        let (started, ready) = tokio::sync::oneshot::channel();
        let task = tokio::spawn(cancellable(id.clone(), async move {
            started.send(()).unwrap();
            std::future::pending::<Result<(), String>>().await
        }));
        ready.await.unwrap();
        task.abort();
        assert!(task.await.unwrap_err().is_cancelled());
        assert_eq!(
            cancellable(id.clone(), async { Err::<(), _>("failed".into()) }).await,
            Err("failed".into())
        );
        assert_eq!(cancellable(id, async { Ok(2) }).await, Ok(2));
        assert_eq!(cancellable(None, async { Ok(3) }).await, Ok(3));
    }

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

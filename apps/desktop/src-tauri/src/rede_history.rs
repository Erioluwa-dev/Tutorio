//! Read-only projections of established desktop conversations and root runs.
//! Never send card payloads, agent steps, tool arguments, or full traces here.
use crate::{run_events::RunEventState, workspace::Workspace};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

const LIMIT: usize = 20;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Match {
    course_id: String,
    snippet: String,
}

pub(crate) fn search(db: &Connection, query: &str) -> rusqlite::Result<Vec<Match>> {
    let needle = query.trim().to_lowercase();
    let mut hits = vec![];
    if needle.is_empty() {
        return Ok(hits);
    }
    let mut stmt = db.prepare(
        "SELECT c.scope, m.text FROM desktop_chat_message m
        JOIN desktop_chat_conversation c ON c.id=m.conversation_id
        WHERE m.role IN ('learner','agent') ORDER BY m.id DESC",
    )?;
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        let text: String = row.get(1)?;
        // SQLite's built-in lower() only handles ASCII. Locate a literal match
        // in Unicode and account for lowercase expansions before slicing.
        let lower = text.to_lowercase();
        let Some(byte) = lower.find(&needle) else {
            continue;
        };
        let mut offset = 0;
        let before = text
            .chars()
            .take_while(|ch| {
                offset += ch.to_lowercase().map(char::len_utf8).sum::<usize>();
                offset <= byte
            })
            .count();
        let scope: String = row.get(0)?;
        hits.push(Match {
            course_id: if scope == "general" {
                String::new()
            } else {
                scope
            },
            snippet: text
                .chars()
                .skip(before.saturating_sub(50))
                .take(180)
                .collect(),
        });
        if hits.len() == LIMIT {
            break;
        }
    }
    Ok(hits)
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    // Older run events have no course link. Never guess based on timestamps.
    #[serde(default)]
    course_id: String,
    stage: String,
    state: RunEventState,
    run_id: String,
}

fn recent(db: &Connection) -> rusqlite::Result<Vec<Summary>> {
    let mut stmt =
        db.prepare("SELECT root_id,event FROM run_log WHERE root_id=run_id ORDER BY seq DESC")?;
    let mut rows = stmt.query([])?;
    let mut seen = HashSet::new();
    let mut summaries = vec![];
    while let Some(row) = rows.next()? {
        let root: String = row.get(0)?;
        if seen.contains(&root) {
            continue;
        }
        let event: String = row.get(1)?;
        let Ok(summary) = serde_json::from_str::<Summary>(&event) else {
            continue;
        };
        if summary.run_id != root {
            continue;
        }
        seen.insert(root);
        summaries.push(summary);
        if summaries.len() == LIMIT {
            break;
        }
    }
    Ok(summaries)
}

#[tauri::command]
pub async fn rede_conversation_search(
    workspace: tauri::State<'_, Workspace>,
    query: String,
) -> Result<Vec<Match>, String> {
    let ws = workspace.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        search(&ws.connection()?, &query).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn rede_recent_runs(
    workspace: tauri::State<'_, Workspace>,
) -> Result<Vec<Summary>, String> {
    recent(&workspace.connection()?).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::params;
    use serde_json::json;

    #[test]
    fn search_literal_unicode_and_general_scope_without_card_or_step_data() {
        let db = Connection::open_in_memory().unwrap();
        crate::chat::init(&db).unwrap();
        db.execute_batch("INSERT INTO desktop_chat_conversation VALUES(1,'general','now'),(2,'course','now');
            INSERT INTO desktop_chat_message (conversation_id,role,text,steps,created)
            VALUES(1,'learner','Éclair 50%','private','now'),(2,'agent','Éclair 50x','private','now')").unwrap();
        assert_eq!(
            json!(search(&db, "50%").unwrap()),
            json!([{"courseId":"","snippet":"Éclair 50%"}])
        );
        assert!(search(&db, "private").unwrap().is_empty());
        assert!(search(&db, "  ").unwrap().is_empty());
        assert!(search(&db, "' OR 1=1 --").unwrap().is_empty());
        let matches = search(&db, "éCLAIR").unwrap();
        assert_eq!(matches.len(), 2);
        assert_eq!(matches[0].course_id, "course");
        let text = "İ🌱".repeat(300) + "where";
        db.execute("INSERT INTO desktop_chat_message(conversation_id,role,text,created) VALUES(2,'learner',?1,'now')",[text]).unwrap();
        let snippet = &search(&db, "where").unwrap()[0].snippet;
        assert!(snippet.ends_with("where"));
        assert!(snippet.chars().count() <= 180);
    }

    #[test]
    fn latest_root_state_only_and_limit_without_tool_arguments() {
        let db = Connection::open_in_memory().unwrap();
        crate::run_events::init(&db).unwrap();
        for n in 0..25 {
            let id = format!("run-{n}");
            for state in ["running", "succeeded"] {
                let event =
                    json!({"runId":id,"stage":"chat","state":state,"args":{"query":"private"}});
                db.execute(
                    "INSERT INTO run_log(root_id,run_id,event) VALUES(?1,?1,?2)",
                    params![id, event.to_string()],
                )
                .unwrap();
            }
        }
        db.execute_batch(
            "INSERT INTO run_log(root_id,run_id,event) VALUES
            ('run-24','step','{\"runId\":\"step\",\"stage\":\"nested\",\"state\":\"failed\"}'),
            ('broken','broken','not-json');",
        )
        .unwrap();
        let runs = recent(&db).unwrap();
        assert_eq!(runs.len(), 20);
        assert_eq!(
            json!(runs[0]),
            json!({"courseId":"","stage":"chat","state":"succeeded","runId":"run-24"})
        );
        assert_eq!(runs[19].run_id, "run-5");
    }
}

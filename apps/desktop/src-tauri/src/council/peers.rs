use std::time::Duration;

use contracts::EventId;
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};
use time::OffsetDateTime;

use crate::workspace::Workspace;

use super::{CouncilResult, storage};

const LIVENESS: i64 = 90;
const TIMEOUT: i64 = 95;

pub fn init(db: &Connection) -> CouncilResult<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS desktop_review_peers (
            id TEXT PRIMARY KEY, label TEXT NOT NULL, provider TEXT NOT NULL, last_seen INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS desktop_review_aliases (
            owner TEXT PRIMARY KEY, id TEXT NOT NULL UNIQUE
        );
        CREATE TABLE IF NOT EXISTS desktop_review_jobs (
            id TEXT PRIMARY KEY, owner TEXT NOT NULL, prompt TEXT NOT NULL, deadline INTEGER NOT NULL,
            started INTEGER NOT NULL, result TEXT
        );
        CREATE INDEX IF NOT EXISTS desktop_review_owner ON desktop_review_jobs (owner, deadline);",
    ).map_err(storage)
}

pub fn register(
    workspace: &Workspace,
    owner: EventId,
    label: &str,
    provider: &str,
) -> CouncilResult<Value> {
    let label = label.trim();
    if !(1..=70).contains(&label.chars().count())
        || label.chars().any(char::is_control)
        || ![
            "claude",
            "codex",
            "opencode",
            "gemini",
            "antigravity",
            "other",
        ]
        .contains(&provider)
    {
        return Err("Provide a recognizable reviewer name and supported provider.".into());
    }
    let db = workspace.connection()?;
    db.execute(
        "DELETE FROM desktop_review_jobs WHERE deadline < ?1",
        [now() - TIMEOUT],
    )
    .map_err(storage)?;
    db.execute(
        "INSERT INTO desktop_review_peers (id, label, provider, last_seen) VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT (id) DO UPDATE SET last_seen = excluded.last_seen",
        params![owner.to_string(), label, provider, now()],
    )
    .map_err(storage)?;
    db.execute(
        "INSERT INTO desktop_review_aliases (owner, id) VALUES (?1, ?2) ON CONFLICT (owner) DO NOTHING",
        params![owner.to_string(), EventId::new().to_string()],
    ).map_err(storage)?;
    let alias: String = db
        .query_row(
            "SELECT id FROM desktop_review_aliases WHERE owner = ?1",
            [owner.to_string()],
            |row| row.get(0),
        )
        .map_err(storage)?;
    Ok(
        json!({"reviewerId": format!("peer:{alias}"), "detail":"Choose this session as a checker in the desktop Council to receive work."}),
    )
}

pub fn roles(db: &Connection, selected: Option<&str>) -> CouncilResult<Vec<Value>> {
    let mut query = db
        .prepare(
            "SELECT a.id, p.label, p.provider, p.last_seen FROM desktop_review_peers p
         JOIN desktop_review_aliases a ON a.owner = p.id WHERE p.last_seen >= ?1 OR a.id = ?2
         ORDER BY last_seen DESC LIMIT 20",
        )
        .map_err(storage)?;
    let now = now();
    let rows = query.query_map(params![now - LIVENESS, selected.and_then(|role| role.strip_prefix("peer:"))], |row| {
        let active = row.get::<_, i64>(3)? >= now - LIVENESS;
        Ok(json!({
            "id": format!("peer:{}", row.get::<_,String>(0)?),
            "label": row.get::<_,String>(1)?,
            "installed": active,
            "mode": if active { "connected" } else { "restricted" },
            "detail": format!("{} · External ACP session. Provider is self-reported. Receives only assigned review text.", row.get::<_,String>(2)?),
        }))
    }).map_err(storage)?;
    rows.collect::<Result<_, _>>().map_err(storage)
}

pub fn active(db: &Connection, role: &str) -> CouncilResult<bool> {
    Ok(owner_by_role(db, role)?.is_some())
}

fn owner_by_role(db: &Connection, role: &str) -> CouncilResult<Option<String>> {
    let Some(alias) = role.strip_prefix("peer:") else {
        return Ok(None);
    };
    db.query_row(
        "SELECT p.id FROM desktop_review_peers p JOIN desktop_review_aliases a ON a.owner = p.id
         WHERE a.id = ?1 AND p.last_seen >= ?2",
        params![alias, now() - LIVENESS],
        |row| row.get(0),
    )
    .optional()
    .map_err(storage)
}

pub async fn solve(workspace: &Workspace, role: &str, prompt: &str) -> CouncilResult<String> {
    if prompt.len() > 120_000 {
        return Err("The review input is too large for an external session.".into());
    }
    let job = EventId::new().to_string();
    let owner = {
        let db = workspace.connection()?;
        let owner = owner_by_role(&db, role)?.ok_or(
            "The external reviewer has disconnected. Connect it again or resume its session.",
        )?;
        let started = now();
        db.execute(
            "INSERT INTO desktop_review_jobs (id, owner, prompt, deadline, started) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![job, owner, prompt, started + TIMEOUT, started],
        ).map_err(storage)?;
        owner
    };
    tokio::time::timeout(Duration::from_secs(TIMEOUT as u64), async {
        loop {
            let result: Option<String> = workspace
                .connection()?
                .query_row(
                    "SELECT result FROM desktop_review_jobs WHERE id = ?1 AND owner = ?2",
                    params![job, owner],
                    |row| row.get(0),
                )
                .map_err(storage)?;
            if let Some(result) = result {
                return Ok(result);
            }
            tokio::time::sleep(Duration::from_millis(350)).await;
        }
    })
    .await
    .map_err(|_| "The external reviewer did not reply before the deadline.")?
}

pub fn poll(workspace: &Workspace, owner: EventId) -> CouncilResult<Value> {
    let owner = owner.to_string();
    let db = workspace.connection()?;
    if db
        .execute(
            "UPDATE desktop_review_peers SET last_seen = ?1 WHERE id = ?2",
            params![now(), owner],
        )
        .map_err(storage)?
        == 0
    {
        return Err("Register this ACP session as a reviewer first.".into());
    }
    let job = db.query_row(
        "SELECT id, prompt, deadline FROM desktop_review_jobs
         WHERE owner = ?1 AND deadline >= ?2 AND result IS NULL ORDER BY started, id LIMIT 1",
        params![owner, now()], |row| Ok(json!({
            "id":row.get::<_,String>(0)?, "prompt":row.get::<_,String>(1)?, "deadline":row.get::<_,i64>(2)?
        })),
    ).optional().map_err(storage)?;
    Ok(json!({"job":job}))
}

pub fn complete(
    workspace: &Workspace,
    owner: EventId,
    job: EventId,
    answer: &str,
) -> CouncilResult<Value> {
    if answer.trim().is_empty() || answer.len() > 48_000 {
        return Err("Return non-empty review results up to 48 KB.".into());
    }
    let updated = workspace.connection()?.execute(
        "UPDATE desktop_review_jobs SET result = ?1 WHERE id = ?2 AND owner = ?3 AND deadline >= ?4 AND result IS NULL",
        params![answer, job.to_string(), owner.to_string(), now()],
    ).map_err(storage)?;
    if updated == 0 {
        return Err(
            "That review belongs to another session, has been answered, or expired.".into(),
        );
    }
    Ok(json!({"accepted":true}))
}

fn now() -> i64 {
    OffsetDateTime::now_utc().unix_timestamp()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_selected_session_receives_and_completes_the_review() {
        let directory = tempfile::tempdir().unwrap();
        let workspace =
            std::sync::Arc::new(Workspace::open(&directory.path().join("test.db")).unwrap());
        init(&workspace.connection().unwrap()).unwrap();
        let selected = EventId::new();
        let other = EventId::new();
        let chosen = register(&workspace, selected, "Verifier", "codex").unwrap();
        register(&workspace, other, "Idle", "other").unwrap();
        let role = chosen["reviewerId"].as_str().unwrap().to_owned();
        assert_ne!(role, format!("peer:{selected}"));
        let shared = workspace.clone();
        tauri::async_runtime::block_on(async {
            let work = tauri::async_runtime::spawn(async move {
                solve(&shared, &role, "Find the median of 1, 3, 5.").await
            });
            let assigned = loop {
                let item = poll(&workspace, selected).unwrap();
                if !item["job"].is_null() {
                    break item;
                }
                tokio::time::sleep(Duration::from_millis(15)).await;
            };
            assert_eq!(assigned["job"]["prompt"], "Find the median of 1, 3, 5.");
            assert!(poll(&workspace, other).unwrap()["job"].is_null());
            let id = serde_json::from_value(assigned["job"]["id"].clone()).unwrap();
            assert!(complete(&workspace, other, id, "5").is_err());
            assert_eq!(
                complete(&workspace, selected, id, "3").unwrap()["accepted"],
                true
            );
            assert!(complete(&workspace, selected, id, "5").is_err());
            assert_eq!(work.await.unwrap().unwrap(), "3");
        });
    }
}

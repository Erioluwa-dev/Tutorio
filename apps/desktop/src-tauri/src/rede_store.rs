//! SQLite persistence for the desktop webview. Existing course events, study
//! evidence and Council settings remain authoritative and are never modified.
use crate::{rede_materials, workspace::Workspace};
use rusqlite::{Connection, OpenFlags, TransactionBehavior, backup::NO_PROGRESS, params};
use serde_json::{Value, json};
use std::collections::HashSet;
use std::path::Path;

type StoreResult<T> = Result<T, String>;
const SCHEMA: i64 = 2;

fn error(e: impl std::fmt::Display) -> String {
    format!("Desktop workspace storage error: {e}")
}

fn version(db: &Connection) -> StoreResult<i64> {
    if !db.table_exists(None, "rede_workspace").map_err(error)? {
        return Ok(0);
    }
    let version = db
        .query_row("SELECT version FROM rede_workspace WHERE id=1", [], |row| {
            row.get::<_, i64>(0)
        })
        .map_err(error)?;
    if !(1..=SCHEMA).contains(&version) {
        return Err(format!(
            "Unsupported workspace schema {version}. Open with a compatible app version."
        ));
    }
    Ok(version)
}

/// Must run before Workspace::open, which may itself initialize tables.
/// SQLite's online backup includes committed WAL pages. A retry never overwrites
/// an earlier snapshot. The final filename only appears after a successful check.
pub fn backup_before_upgrade(database: &Path) -> StoreResult<()> {
    if !database.try_exists().map_err(error)? || database.metadata().map_err(error)?.len() == 0 {
        return Ok(());
    }
    let source =
        Connection::open_with_flags(database, OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(error)?;
    if version(&source)? == SCHEMA {
        return Ok(());
    }
    let dir = database.parent().ok_or("Missing database directory")?;
    let temp = tempfile::Builder::new()
        .prefix(".rede-snapshot-")
        .tempfile_in(dir)
        .map_err(error)?;
    source
        .backup("main", temp.path(), NO_PROGRESS)
        .map_err(error)?;
    {
        let copy = Connection::open(temp.path()).map_err(error)?;
        copy.pragma_update(None, "journal_mode", "DELETE")
            .map_err(error)?;
        let result: String = copy
            .query_row("PRAGMA integrity_check", [], |row| row.get(0))
            .map_err(error)?;
        if result != "ok" {
            return Err("Workspace backup failed its integrity check. Migration cancelled.".into());
        }
    }
    temp.as_file().sync_all().map_err(error)?;
    let timestamp = time::OffsetDateTime::now_utc().unix_timestamp_nanos();
    temp.persist_noclobber(dir.join(format!("tutorio.before-rede-v{SCHEMA}-{timestamp}.db")))
        .map_err(error)?;
    Ok(())
}

fn connect(workspace: &Workspace) -> StoreResult<Connection> {
    let db = workspace.connection()?;
    db.pragma_update(None, "foreign_keys", true)
        .map_err(error)?;
    Ok(db)
}

pub fn init(workspace: &Workspace) -> StoreResult<()> {
    let mut db = connect(workspace)?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(error)?;
    let mut current = version(&tx)?;
    if current == 0 {
        tx.execute_batch(include_str!("rede_store/v1.sql"))
            .map_err(error)?;
        rede_materials::init(&tx)?;
        current = 1;
    }
    if current < 2 {
        tx.execute_batch(include_str!("rede_sources/v2.sql"))
            .map_err(error)?;
        tx.execute("UPDATE rede_workspace SET version=2 WHERE id=1", [])
            .map_err(error)?;
    }
    tx.commit().map_err(error)
}

fn parse(raw: &str) -> StoreResult<Value> {
    serde_json::from_str(raw).map_err(error)
}

fn required_id(value: &Value) -> StoreResult<&str> {
    value["id"]
        .as_str()
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| "Missing workspace item ID.".to_owned())
}

// root is a full UI snapshot. Keep stable rows intact when saving a composer
// edit, even for long histories. Per-thread studies have their own patch API.
fn save_root(db: &Connection, mut root: Value) -> StoreResult<()> {
    let settings = root.as_object_mut().ok_or("Invalid workspace settings.")?;
    let Some(Value::Array(threads)) = settings.remove("threads") else {
        return Err("Invalid workspace threads.".into());
    };
    let jobs = match settings.get_mut("jobs") {
        Some(Value::Array(list)) => std::mem::take(list),
        None => vec![],
        _ => return Err("Invalid workspace jobs.".into()),
    };
    let mut ids = HashSet::new();
    let mut message = db
        .prepare(
            "INSERT INTO rede_messages(thread_id,position,body) VALUES (?1,?2,?3)
        ON CONFLICT(thread_id,position) DO UPDATE SET body=excluded.body WHERE body<>excluded.body",
        )
        .map_err(error)?;
    for (index, mut thread) in threads.into_iter().enumerate() {
        let id = required_id(&thread)?.to_owned();
        if !ids.insert(id.clone()) {
            return Err("Duplicate thread ID.".into());
        }
        let fields = thread.as_object_mut().ok_or("Invalid thread.")?;
        let Some(Value::Array(messages)) = fields.remove("messages") else {
            return Err("Invalid thread messages.".into());
        };
        let draft = fields.remove("draft");
        db.execute(
            "INSERT INTO rede_threads(id,position,metadata) VALUES (?1,?2,?3)
            ON CONFLICT(id) DO UPDATE SET position=excluded.position,metadata=excluded.metadata
            WHERE position<>excluded.position OR metadata<>excluded.metadata",
            params![id, index as i64, thread.to_string()],
        )
        .map_err(error)?;
        match draft {
            Some(Value::String(text)) => db.execute("INSERT INTO rede_drafts(thread_id,content) VALUES (?1,?2)
                ON CONFLICT(thread_id) DO UPDATE SET content=excluded.content WHERE content<>excluded.content",params![id,text]),
            None => db.execute("DELETE FROM rede_drafts WHERE thread_id=?1",[&id]),
            _ => return Err("Invalid thread draft.".into()),
        }.map_err(error)?;
        db.execute(
            "DELETE FROM rede_messages WHERE thread_id=?1 AND position>=?2",
            params![id, messages.len() as i64],
        )
        .map_err(error)?;
        for (pos, item) in messages.into_iter().enumerate() {
            if !item.is_object() {
                return Err("Invalid message.".into());
            }
            message
                .execute(params![id, pos as i64, item.to_string()])
                .map_err(error)?;
        }
    }
    db.execute(
        "DELETE FROM rede_threads WHERE id NOT IN (SELECT value FROM json_each(?1))",
        [json!(ids).to_string()],
    )
    .map_err(error)?;
    ids.clear();
    for (index, job) in jobs.into_iter().enumerate() {
        let id = required_id(&job)?;
        if !ids.insert(id.to_owned()) {
            return Err("Duplicate job ID.".into());
        }
        db.execute(
            "INSERT INTO rede_jobs(id,position,body) VALUES (?1,?2,?3)
            ON CONFLICT(id) DO UPDATE SET position=excluded.position,body=excluded.body
            WHERE position<>excluded.position OR body<>excluded.body",
            params![id, index as i64, job.to_string()],
        )
        .map_err(error)?;
    }
    db.execute(
        "DELETE FROM rede_jobs WHERE id NOT IN (SELECT value FROM json_each(?1))",
        [json!(ids).to_string()],
    )
    .map_err(error)?;
    db.execute(
        "UPDATE rede_workspace SET settings=?1 WHERE id=1 AND settings IS NOT ?1",
        [root.to_string()],
    )
    .map_err(error)?;
    Ok(())
}

fn items(
    statement: &mut rusqlite::Statement,
    args: impl rusqlite::Params,
) -> StoreResult<Vec<Value>> {
    statement
        .query_map(args, |r| r.get::<_, String>(0))
        .map_err(error)?
        .map(|row| parse(&row.map_err(error)?))
        .collect()
}

fn load_root(db: &Connection) -> StoreResult<Value> {
    let settings: Option<String> = db
        .query_row(
            "SELECT settings FROM rede_workspace WHERE id=1",
            [],
            |row| row.get(0),
        )
        .map_err(error)?;
    let Some(settings) = settings else {
        return Ok(Value::Null);
    };
    let mut root = parse(&settings)?;
    let mut threads = Vec::new();
    let mut query = db.prepare("SELECT t.id,t.metadata,d.content FROM rede_threads t LEFT JOIN rede_drafts d ON t.id=d.thread_id ORDER BY t.position").map_err(error)?;
    let mut rows = query.query([]).map_err(error)?;
    let mut messages = db
        .prepare("SELECT body FROM rede_messages WHERE thread_id=?1 ORDER BY position")
        .map_err(error)?;
    while let Some(row) = rows.next().map_err(error)? {
        let id: String = row.get(0).map_err(error)?;
        let mut thread = parse(&row.get::<_, String>(1).map_err(error)?)?;
        if let Some(draft) = row.get::<_, Option<String>>(2).map_err(error)? {
            thread["draft"] = Value::String(draft);
        }
        thread["messages"] = Value::Array(items(&mut messages, [id])?);
        threads.push(thread);
    }
    root["threads"] = Value::Array(threads);
    if root.get("jobs").is_some() {
        let mut jobs = db
            .prepare("SELECT body FROM rede_jobs ORDER BY position")
            .map_err(error)?;
        root["jobs"] = Value::Array(items(&mut jobs, [])?);
    }
    Ok(root)
}

fn save_studies(db: &Connection, studies: &Value, legacy: bool) -> StoreResult<()> {
    for (id, value) in studies.as_object().ok_or("Invalid studies map.")? {
        if id.trim().is_empty() {
            return Err("Missing study ID.".into());
        }
        let decoded;
        let study = if legacy {
            decoded = parse(value.as_str().ok_or("Expected raw study JSON.")?)?;
            &decoded
        } else {
            value
        };
        if !study.is_object() {
            return Err("Invalid study.".into());
        }
        rede_materials::save(db, id, study)?;
    }
    Ok(())
}

// A crash or storage quota error could leave study keys without their root
// thread. Restore a visible sidebar entry while retaining the original key.
fn import_root(db: &Connection, input: &Value) -> StoreResult<()> {
    let studies = input["studies"].as_object().ok_or("Invalid studies map.")?;
    let mut root = match input.get("root") {
        Some(Value::Null) if studies.is_empty() => return Ok(()),
        Some(Value::Null) => json!({"threads":[]}),
        Some(Value::String(raw)) => parse(raw)?,
        _ => return Err("Expected raw workspace JSON or null.".into()),
    };
    let lead = root["roles"][0]
        .as_str()
        .unwrap_or("Claude Code")
        .to_owned();
    let threads = root
        .get_mut("threads")
        .and_then(Value::as_array_mut)
        .ok_or("Invalid workspace threads.")?;
    let known: HashSet<_> = threads
        .iter()
        .filter_map(|t| t["id"].as_str().map(str::to_owned))
        .collect();
    for id in studies.keys().filter(|id| !known.contains(*id)) {
        threads.push(json!({
            "id":id, "title":"Recovered notes", "course":"", "messages":[], "draft":"",
            "mode":"Chat", "depthMode":"auto", "agent":lead, "model":"Auto", "effort":"Auto"
        }));
    }
    save_root(db, root)
}

fn open(workspace: &Workspace, legacy: Option<Value>) -> StoreResult<Value> {
    let mut db = connect(workspace)?;
    let behavior = if legacy.is_some() {
        TransactionBehavior::Immediate
    } else {
        TransactionBehavior::Deferred
    };
    let tx = db.transaction_with_behavior(behavior).map_err(error)?;
    let (mut revision, mut imported): (i64, bool) = tx
        .query_row(
            "SELECT revision, EXISTS(SELECT 1 FROM rede_import) FROM rede_workspace WHERE id=1",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(error)?;
    if !imported && let Some(input) = legacy {
        import_root(&tx, &input)?;
        save_studies(&tx, &input["studies"], true)?;
        tx.execute(
            "INSERT INTO rede_import(id,raw) VALUES (1,?1)",
            [input.to_string()],
        )
        .map_err(error)?;
        tx.execute(
            "UPDATE rede_workspace SET revision=revision+1 WHERE id=1",
            [],
        )
        .map_err(error)?;
        revision += 1;
        imported = true;
    }
    let result = json!({"revision":revision,"imported":imported,"root":load_root(&tx)?,"studies":rede_materials::load(&tx)?});
    tx.commit().map_err(error)?;
    Ok(result)
}

fn save_with_drafts(
    workspace: &Workspace,
    revision: i64,
    root: Option<Value>,
    studies: Value,
    drafts: Option<Value>,
) -> StoreResult<Value> {
    let mut db = connect(workspace)?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(error)?;
    let updated = tx.execute("UPDATE rede_workspace SET revision=revision+1 WHERE id=1 AND revision=?1 AND EXISTS(SELECT 1 FROM rede_import)",[revision]).map_err(error)?;
    if updated != 1 {
        return Err("Workspace conflict. Reopen before saving.".into());
    }
    if let Some(root) = root {
        save_root(&tx, root)?;
    }
    if let Some(drafts) = drafts {
        let drafts = drafts.as_object().ok_or("Invalid drafts.")?;
        for (id, value) in drafts {
            let text = value.as_str().ok_or("Invalid thread draft.")?;
            tx.execute(
                "INSERT INTO rede_drafts(thread_id,content) SELECT id,?2 FROM rede_threads WHERE id=?1
                 ON CONFLICT(thread_id) DO UPDATE SET content=excluded.content WHERE content<>excluded.content",
                params![id, text],
            ).map_err(error)?;
        }
    }
    save_studies(&tx, &studies, false)?;
    tx.commit().map_err(error)?;
    Ok(json!({"revision":revision+1}))
}

#[cfg(test)]
fn save(
    workspace: &Workspace,
    revision: i64,
    root: Option<Value>,
    studies: Value,
) -> StoreResult<Value> {
    save_with_drafts(workspace, revision, root, studies, None)
}

#[tauri::command]
pub async fn rede_workspace_open(
    workspace: tauri::State<'_, Workspace>,
    legacy: Option<Value>,
) -> StoreResult<Value> {
    open(&workspace, legacy)
}

#[tauri::command]
pub async fn rede_workspace_save(
    workspace: tauri::State<'_, Workspace>,
    revision: i64,
    root: Option<Value>,
    studies: Value,
    drafts: Option<Value>,
) -> StoreResult<Value> {
    save_with_drafts(&workspace, revision, root, studies, drafts)
}

#[cfg(test)]
mod tests;
#[cfg(test)]
mod perf;

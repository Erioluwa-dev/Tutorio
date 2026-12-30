use super::*;

fn setup() -> (tempfile::TempDir, Workspace) {
    let dir = tempfile::tempdir().unwrap();
    let w = Workspace::open(&dir.path().join("tutorio.db")).unwrap();
    init(&w).unwrap();
    (dir, w)
}

fn root() -> Value {
    json!({
        "threads":[
            {"id":"b","draft":"unsent","title":"B","messages":[{"role":"user","text":"Hello"},{"role":"assistant","text":"Hi!"}]},
            {"id":"a","messages":[]}
        ],
        "jobs":[{"id":"job","phase":"done"}],
        "current":"b","timings":{"job":123}
    })
}

#[test]
fn draft_patches_are_revision_checked_and_survive_reopen() {
    let (dir, w) = setup();
    open(&w, Some(json!({"root":root().to_string(),"studies":{}}))).unwrap();
    save_with_drafts(
        &w,
        1,
        None,
        json!({}),
        Some(json!({"b":"latest", "unknown":"ignored"})),
    )
    .unwrap();
    assert!(
        save_with_drafts(&w, 1, None, json!({}), Some(json!({"b":"stale"})))
            .unwrap_err()
            .contains("conflict")
    );
    drop(w);
    let reopened = Workspace::open(&dir.path().join("tutorio.db")).unwrap();
    let loaded = open(&reopened, None).unwrap();
    assert_eq!(loaded["root"]["threads"][0]["draft"], "latest");
    assert_eq!(loaded["root"]["threads"].as_array().unwrap().len(), 2);
    let mut next = root();
    next["threads"]
        .as_array_mut()
        .unwrap()
        .push(json!({"id":"new","draft":"root draft","messages":[]}));
    save_with_drafts(
        &reopened,
        2,
        Some(next),
        json!({}),
        Some(json!({"new":"patch wins"})),
    )
    .unwrap();
    assert_eq!(
        open(&reopened, None).unwrap()["root"]["threads"][2]["draft"],
        "patch wins"
    );
}

#[test]
fn import_once_with_raw_backup_orphans_and_authoritative_course() {
    let (_dir, w) = setup();
    let course = w.create_course("Topology").unwrap();
    assert_eq!(
        open(&w, None).unwrap(),
        json!({"root":null,"studies":{},"imported":false,"revision":0})
    );
    assert!(save(&w, 0, Some(root()), json!({})).is_err());
    let legacy = json!({"root":root().to_string(),"studies":{"orphan":"{  \"pos\": 0 }","b":"{}"}});
    let opened = open(&w, Some(legacy.clone())).unwrap();
    let mut recovered = opened["root"].clone();
    let extra = recovered["threads"].as_array_mut().unwrap().pop().unwrap();
    assert_eq!(extra["id"], "orphan");
    assert_eq!(extra["title"], "Recovered notes");
    assert_eq!(recovered, root());
    assert_eq!(opened["studies"], json!({"orphan":{"pos":0},"b":{}}));
    assert_eq!(opened["revision"], 1);
    assert_eq!(opened["imported"], true);
    init(&w).unwrap();
    assert_eq!(
        open(&w, Some(json!({"root":null,"studies":{}}))).unwrap(),
        opened
    );
    let backup: String = w
        .connection()
        .unwrap()
        .query_row("SELECT raw FROM rede_import", [], |row| row.get(0))
        .unwrap();
    assert_eq!(parse(&backup).unwrap(), legacy);
    assert_eq!(w.course(course.id).unwrap().title, "Topology");
}

#[test]
fn failures_roll_back_schema_import_and_late_study_errors() {
    let dir = tempfile::tempdir().unwrap();
    let w = Workspace::open(&dir.path().join("tutorio.db")).unwrap();
    let db = w.connection().unwrap();
    db.execute_batch("CREATE TABLE rede_jobs(x);").unwrap();
    assert!(init(&w).is_err());
    assert_eq!(version(&db).unwrap(), 0);
    db.execute_batch("DROP TABLE rede_jobs;").unwrap();
    init(&w).unwrap();
    let empty = open(&w, None).unwrap();
    for legacy in [
        json!({"root":root().to_string(),"studies":{"a":"{}","z":"{"}}),
        json!({"root":"{\"threads\":[{\"id\":\"a\",\"messages\":[]},{\"id\":\"a\",\"messages\":[]}]}","studies":{}}),
    ] {
        assert!(open(&w, Some(legacy)).is_err());
        assert_eq!(open(&w, None).unwrap(), empty);
    }
    let fresh = open(&w, Some(json!({"root":null,"studies":{}}))).unwrap();
    assert!(fresh["root"].is_null());
    assert!(save(&w, 1, Some(root()), json!({"a":{},"z":null})).is_err());
    assert_eq!(open(&w, None).unwrap(), fresh);
    db.execute_batch("UPDATE rede_workspace SET version=3;")
        .unwrap();
    assert!(init(&w).is_err());
}

#[test]
fn migrates_v1_with_backup_and_preserves_existing_data() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("v1.db");
    let db = Connection::open(&path).unwrap();
    db.execute_batch(include_str!("v1.sql")).unwrap();
    db.execute("UPDATE rede_workspace SET settings=?1,revision=7 WHERE id=1", [r#"{"kept":true}"#]).unwrap();
    db.execute("INSERT INTO rede_threads(id,position,metadata) VALUES('keep',0,'{}')", []).unwrap();
    drop(db);
    backup_before_upgrade(&path).unwrap();
    let ws = Workspace::open(&path).unwrap();
    init(&ws).unwrap();
    let db = ws.connection().unwrap();
    assert_eq!(version(&db).unwrap(), 2);
    assert_eq!(db.query_row("SELECT settings FROM rede_workspace WHERE id=1", [], |r| r.get::<_,String>(0)).unwrap(), r#"{"kept":true}"#);
    assert_eq!(db.query_row("SELECT id FROM rede_threads", [], |r| r.get::<_,String>(0)).unwrap(), "keep");
    assert_eq!(db.query_row("SELECT COUNT(*) FROM rede_source_fts", [], |r| r.get::<_,i64>(0)).unwrap(), 0);
    let backup = dir.path().read_dir().unwrap().map(|e|e.unwrap().path()).find(|p|p.file_name().unwrap().to_string_lossy().starts_with("tutorio.before-rede-v2-")).unwrap();
    let copy=Connection::open(backup).unwrap();assert_eq!(version(&copy).unwrap(),1);
}

#[test]
fn stale_writers_rejected_drafts_do_not_rewrite_messages_and_studies_are_patches() {
    let (_dir, w) = setup();
    open(
        &w,
        Some(json!({"root":root().to_string(),"studies":{"a":"{}","b":"{}"}})),
    )
    .unwrap();
    w.connection().unwrap().execute_batch("
        CREATE TRIGGER unchanged BEFORE UPDATE ON rede_messages BEGIN SELECT RAISE(ABORT,'message updated'); END;
        CREATE TRIGGER untouched BEFORE DELETE ON rede_messages BEGIN SELECT RAISE(ABORT,'message removed'); END;"
    ).unwrap();
    let mut edited = root();
    edited["threads"][0]["draft"] = json!("new draft");
    assert_eq!(
        save(&w, 1, Some(edited.clone()), json!({})).unwrap()["revision"],
        2
    );
    assert!(
        save(&w, 1, Some(root()), json!({}))
            .unwrap_err()
            .contains("conflict")
    );
    save(&w, 2, None, json!({"b":{"testExtension":1}})).unwrap();
    let loaded = open(&w, None).unwrap();
    assert_eq!(loaded["studies"], json!({"a":{},"b":{"testExtension":1}}));
    assert_eq!(loaded["root"], edited);
    let db = w.connection().unwrap();
    db.execute_batch("DROP TRIGGER untouched;").unwrap();
    save(&w, 3, Some(json!({"threads":[],"jobs":[]})), json!({})).unwrap();
    for table in ["rede_messages", "rede_drafts", "rede_jobs"] {
        assert_eq!(
            db.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            0
        );
    }
    assert_eq!(open(&w, None).unwrap()["studies"], loaded["studies"]);
}

#[test]
fn restore_snapshot_includes_uncheckpointed_wal_and_skips_empty_or_current_database() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("tutorio.db");
    backup_before_upgrade(&path).unwrap();
    std::fs::write(&path, []).unwrap();
    backup_before_upgrade(&path).unwrap();
    assert_eq!(dir.path().read_dir().unwrap().count(), 1);
    let w = Workspace::open(&path).unwrap();
    let live = w.connection().unwrap();
    live.execute_batch("PRAGMA wal_autocheckpoint=0; CREATE TABLE old_workspace(x); INSERT INTO old_workspace VALUES(42);").unwrap();
    assert!(dir.path().join("tutorio.db-wal").metadata().unwrap().len() > 0);
    backup_before_upgrade(&path).unwrap();
    init(&w).unwrap();
    backup_before_upgrade(&path).unwrap();
    let files: Vec<_> = dir
        .path()
        .read_dir()
        .unwrap()
        .map(|e| e.unwrap().path())
        .filter(|p| {
            p.file_name()
                .unwrap()
                .to_string_lossy()
                .starts_with("tutorio.before-rede-")
        })
        .collect();
    assert_eq!(files.len(), 1);
    drop(live);
    for suffix in ["", "-wal", "-shm", "-journal"] {
        let file = dir.path().join(format!("tutorio.db{suffix}"));
        if file.exists() {
            std::fs::rename(file, dir.path().join(format!("old.db{suffix}"))).unwrap();
        }
    }
    std::fs::copy(&files[0], &path).unwrap();
    let restored = Connection::open(&path).unwrap();
    assert_eq!(version(&restored).unwrap(), 0);
    assert_eq!(
        restored
            .query_row("SELECT x FROM old_workspace", [], |row| row
                .get::<_, i64>(0))
            .unwrap(),
        42
    );
    assert_eq!(
        restored
            .query_row("PRAGMA integrity_check", [], |row| row.get::<_, String>(0))
            .unwrap(),
        "ok"
    );
}

#[test]
fn study_without_legacy_root_reopens_in_its_own_thread() {
    let (_dir, w) = setup();
    let note = json!({"notes":[{"title":"Topic","body":"Original","versions":[]}]});
    let legacy = json!({"root":null,"studies":{"missing":note.to_string()}});
    open(&w, Some(legacy)).unwrap();
    let reopened = open(&w, None).unwrap();
    let recovered = &reopened["root"]["threads"][0];
    assert_eq!(recovered["id"], "missing");
    assert_eq!(recovered["title"], "Recovered notes");
    assert_eq!(reopened["studies"]["missing"], note);
}

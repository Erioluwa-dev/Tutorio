use super::*;
use rusqlite::params;
use std::time::Instant;

fn elapsed(label: &str, start: Instant) {
    println!("rede-perf rust {label}: {:.2} ms", start.elapsed().as_secs_f64() * 1000.0);
}

#[test]
#[ignore = "manual Phase 6 performance probe; run with --ignored --nocapture"]
fn large_workspace_store_probe() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("tutorio.db");
    let workspace = Workspace::open(&path).unwrap();
    init(&workspace).unwrap();
    let mut threads = Vec::with_capacity(600);
    for chat in 0..600 {
        let count = match chat { 0 => 20, 1 => 200, 2 => 1000, _ if chat - 3 < 124 => 49, _ => 48 };
        let messages: Vec<_> = (0..count).map(|n| json!({
            "role": if n % 2 == 0 { "user" } else { "assistant" },
            "agent": "Codex",
            "text": if n % 97 == 0 { format!("Explain T(n)=2T(n/2)+n in chat {chat}, message {n}; ```js const f = x => x * 2; ```") } else { format!("Deterministic sample discussion in course {}, chat {chat}, message {n}.", chat % 40) }
        })).collect();
        threads.push(json!({ "id":format!("chat-{chat}"), "title":format!("Topic {chat}"), "course":format!("course-{}", chat % 40), "draft":"", "messages":messages }));
    }
    let root = json!({"threads":threads,"current":"chat-0","jobs":[],"roles":["Codex","Same as lead"],"timings":{}});
    let notes: Vec<_> = (0..1500).map(|n| json!({
        "title":format!("Study note {n}"),
        "body":format!("# Key idea\n\nCourse {} deterministic study note.\n\n## Worked example\n\nFor the recurrence $T(n)=2T(n/2)+n$, the bound is O(n log n).", n % 40),
        "versions":[{"title":format!("Study note {n}"),"body":"Earlier deterministic revision.","date":1700000000000_i64+n}]
    })).collect();
    let cards: Vec<_> = (0..6000).map(|n| json!([format!("Prompt {n}"), format!("Answer {n}")])).collect();
    let study = json!({"active":0,"pos":0,"notes":notes,"cards":cards,"learned":[],"chats":{}});
    let imported = json!({"root":root.to_string(),"studies":{"chat-0":study.to_string()}});

    let start = Instant::now();
    open(&workspace, Some(imported)).unwrap();
    elapsed("open and import", start);

    let start = Instant::now();
    let loaded = open(&workspace, None).unwrap();
    elapsed("workspace load", start);

    let mut edited = loaded["root"].clone();
    edited["threads"][0]["draft"] = json!("A small measured draft edit.");
    let start = Instant::now();
    save(&workspace, loaded["revision"].as_i64().unwrap(), Some(edited), json!({})).unwrap();
    elapsed("small save", start);

    let current = open(&workspace, None).unwrap();
    let start = Instant::now();
    save(&workspace, current["revision"].as_i64().unwrap(), None, json!({})).unwrap();
    elapsed("no-change save", start);

    let db = workspace.connection().unwrap();
    crate::chat::init(&db).unwrap();
    db.execute("INSERT INTO desktop_chat_conversation(scope,created) VALUES('course-1','now')", []).unwrap();
    let conversation: i64 = db.last_insert_rowid();
    {
        let mut insert = db.prepare_cached("INSERT INTO desktop_chat_message(conversation_id,role,text,created) VALUES(?1,?2,?3,'now')").unwrap();
        for n in 0..30000 {
            insert.execute(params![conversation, if n % 2 == 0 { "learner" } else { "agent" }, format!("Message {n} with a searchable token in deterministic course text.")]).unwrap();
        }
    }
    let start = Instant::now();
    let mut stmt = db.prepare("SELECT text FROM desktop_chat_message WHERE role IN ('learner','agent') ORDER BY id DESC").unwrap();
    let mut rows = stmt.query([]).unwrap();
    let mut found = 0;
    while let Some(row) = rows.next().unwrap() {
        let text: String = row.get(0).unwrap();
        if text.to_lowercase().contains("searchable token") { found += 1; }
        if found == 20 { break; }
    }
    elapsed("conversation search scan (query loop matching rede_history)", start);

    let old = dir.path().join("before-upgrade.db");
    {
        let old_db = Connection::open(&old).unwrap();
        old_db.execute_batch("CREATE TABLE old_course_data(value TEXT); INSERT INTO old_course_data VALUES('preserve');").unwrap();
    }
    let start = Instant::now();
    backup_before_upgrade(&old).unwrap();
    elapsed("pre-upgrade backup", start);
}

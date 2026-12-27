use super::*;

fn fixture() -> Value {
    json!({
        "notes":[{"title":"Calculus","body":"Intro\r\n## Limits\r\nε → 0\r\n~~~rust\n# Hidden\n~~~\n## Series\n∑",
        "authored":true,"versions":[{"title":"Draft","body":"# Start","date":123,"author":"Sam"}]},
        {"title":"Reading","body":"","versions":[]}],
        "active":0,"pos":1,"learned":[1,0],"cards":[["a","A"],["b","B"]],
        "draft":{"title":"New","body":"typed","index":null,"type":"topic","optional":true},
        "chats":{"note0":[{"role":"Tutor","text":"Sure","depth":{"section":"Series","level":4}}],"Exam":[]},
        "Quiz":{"questions":[{"q":"a","a":"A","options":["A","B"],"hint":false}],
          "responses":{"0":"B"},"done":true,"index":0,"until":null},
        "Exam":{"questions":[{"q":"b","a":"B","options":["B","A"]}],
          "responses":{},"done":false,"until":1876543210123_i64,"index":0,"watch":true},
        "extensions":{"future":[3,null,true]}
    })
}

fn ids(c: &Connection) -> Vec<(i64, i64)> {
    c.prepare("SELECT document_id,section_id FROM rede_study_sections ORDER BY document_id,ordinal")
        .unwrap()
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap()
}

fn section_rows(c: &Connection) -> Vec<(i64, String, String)> {
    c.prepare("SELECT section_id,heading,markdown FROM rede_study_sections WHERE heading!='' ORDER BY ordinal")
        .unwrap()
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap()
}

fn save_section_body(c: &Connection, body: &str) {
    save(c, "sections", &json!({"notes":[{"title":"Note","body":body,"versions":[]}]})).unwrap();
}

fn reopened(path: &std::path::Path) -> Connection {
    let c = Connection::open(path).unwrap();
    init(&c).unwrap();
    c
}

#[test]
fn note_version_and_draft_extensions_survive_a_file_reopen() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("materials.db");
    let source = json!([{"role":"Tutor","agent":"Codex","thread":"t1","date":1}]);
    let mut study = fixture();
    study["notes"][0]["sources"] = source.clone();
    study["notes"][0]["versions"][0]["sources"] = source.clone();
    study["notes"][0]["versions"].as_array_mut().unwrap().push(json!({
        "title":"Second", "body":"Another saved body", "date":124,
        "sources":[{"role":"Tutor","agent":"Codex","thread":"t2","date":2}]
    }));
    study["draft"]["sources"] = source.clone();
    {
        let c = Connection::open(&path).unwrap();
        init(&c).unwrap();
        save(&c, "file", &study).unwrap();
    }
    let loaded = load(&reopened(&path)).unwrap();
    assert_eq!(loaded["file"]["notes"][0]["sources"], source);
    assert_eq!(loaded["file"]["notes"][0]["versions"][0]["sources"], source);
    assert_eq!(loaded["file"]["notes"][0]["versions"][1]["sources"][0]["thread"], "t2");
    assert_eq!(loaded["file"]["draft"]["sources"], source);
}

#[test]
fn restore_shaped_saves_keep_version_order_sources_and_twenty_entries() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("restore.db");
    let versions: Vec<Value> = (0..20).map(|i| json!({
        "title":format!("v{i}"), "body":format!("body-{i}"), "date":i,
        "sources":[{"role":"Tutor","agent":"Codex","thread":format!("t{i}"),"date":i}]
    })).collect();
    let old_body = versions[7]["body"].clone();
    let mut study = json!({"notes":[{"title":"Restore","body":"current-body","versions":versions}]});
    {
        let c = Connection::open(&path).unwrap();
        init(&c).unwrap();
        save(&c, "restore", &study).unwrap();
    }
    let mut loaded = load(&reopened(&path)).unwrap()["restore"].clone();
    // Restoring v7 makes the displaced current body the first version while
    // retaining the remaining 19 entries and each version's extension fields.
    let mut restored_versions = vec![json!({
        "title":"Restore", "body":"current-body", "date":999,
        "sources":[{"role":"Tutor","agent":"Codex","thread":"displaced","date":999}]
    })];
    restored_versions.extend(loaded["notes"][0]["versions"].as_array().unwrap().iter()
        .enumerate().filter(|(i, _)| *i != 7).map(|(_, v)| v.clone()));
    study["notes"][0]["body"] = old_body;
    study["notes"][0]["versions"] = json!(restored_versions);
    {
        let c = Connection::open(&path).unwrap();
        save(&c, "restore", &study).unwrap();
    }
    loaded = load(&reopened(&path)).unwrap()["restore"].clone();
    assert_eq!(loaded["notes"][0]["body"], "body-7");
    let saved = loaded["notes"][0]["versions"].as_array().unwrap();
    assert_eq!(saved.len(), 20);
    assert_eq!(saved[0]["body"], "current-body");
    assert_eq!(saved[0]["sources"][0]["thread"], "displaced");
    let expected: Vec<_> = (0..20).filter(|i| *i != 7).collect();
    for (actual, original) in saved[1..].iter().zip(expected) {
        assert_eq!(actual["body"], format!("body-{original}"));
        assert_eq!(actual["sources"][0]["thread"], format!("t{original}"));
    }
}

#[test]
fn running_exam_reopens_with_deadline_responses_and_saved_question_snapshot() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("exam.db");
    let mut study = json!({
        "cards":[["old deck prompt", "old deck answer"]],
        "Exam":{"questions":[{"q":"earlier snapshot","a":"earlier answer","options":["A","B"]},
            {"q":"snapshot question","a":"snapshot answer","options":["A","B"],
            "source":{"section":"Unit 1","version":4}}],
            "responses":{"0":"B"},"index":1,"until":1876543210123_i64,"done":false,
            "mode":"timed"}
    });
    {
        let c = Connection::open(&path).unwrap();
        init(&c).unwrap();
        save(&c, "exam", &study).unwrap();
    }
    study["cards"][0][0] = json!("edited deck prompt");
    study["cards"][0][1] = json!("edited deck answer");
    {
        let c = Connection::open(&path).unwrap();
        save(&c, "exam", &study).unwrap();
    }
    let exam = &load(&reopened(&path)).unwrap()["exam"]["Exam"];
    assert_eq!(exam["until"], 1876543210123_i64);
    assert_eq!(exam["index"], 1);
    assert_eq!(exam["responses"]["0"], "B");
    assert_eq!(exam["questions"][1]["q"], "snapshot question");
    assert_eq!(exam["questions"][1]["a"], "snapshot answer");
    assert_eq!(exam["questions"][1]["source"]["version"], 4);
}

#[test]
fn duplicate_headings_follow_their_passages_when_reordered() {
    let c = Connection::open_in_memory().unwrap();
    init(&c).unwrap();
    save_section_body(&c, "## Step\nalpha\n## Step\nbeta");
    let before = section_rows(&c);

    save_section_body(&c, "## Step\nbeta\n## Step\nalpha");
    let after = section_rows(&c);

    assert_eq!(after[0].0, before[1].0);
    assert_eq!(after[1].0, before[0].0);
}

#[test]
fn unique_passages_keep_ids_through_rename_and_reorder() {
    let c = Connection::open_in_memory().unwrap();
    init(&c).unwrap();
    save_section_body(&c, "## A\na\n## B\nb\n## C\nc\n## D\nd");
    let before = section_rows(&c);

    save_section_body(&c, "## D\nd\n## C-renamed\nc\n## A\na\n## B-renamed\nb");
    let after = section_rows(&c);

    assert_eq!(after.iter().map(|row| row.0).collect::<Vec<_>>(), vec![before[3].0, before[2].0, before[0].0, before[1].0]);
}

#[test]
fn simple_section_rename_reorder_insert_and_delete_keep_expected_ids() {
    let c = Connection::open_in_memory().unwrap();
    init(&c).unwrap();
    save_section_body(&c, "## A\na\n## B\nb");
    let before = section_rows(&c);

    save_section_body(&c, "## A-renamed\na\n## B\nb");
    let renamed = section_rows(&c);
    assert_eq!(renamed[0].0, before[0].0);

    save_section_body(&c, "## B\nb\n## A-renamed\na\n## C\nc");
    let inserted = section_rows(&c);
    assert_eq!(inserted[0].0, before[1].0);
    assert_eq!(inserted[1].0, before[0].0);
    assert_ne!(inserted[2].0, before[0].0);
    assert_ne!(inserted[2].0, before[1].0);

    save_section_body(&c, "## C\nc\n## A-renamed\na");
    let deleted = section_rows(&c);
    assert_eq!(deleted.iter().map(|row| row.0).collect::<Vec<_>>(), vec![inserted[2].0, before[0].0]);
}

#[test]
fn repeated_and_empty_bodies_use_deterministic_fallbacks() {
    let c = Connection::open_in_memory().unwrap();
    init(&c).unwrap();
    save_section_body(&c, "## First\nsame\n## Second\nsame\n## Empty\n");
    let before = section_rows(&c);

    save_section_body(&c, "## Renamed one\nsame\n## Renamed two\nsame\n## Renamed empty\n");
    let after = section_rows(&c);

    assert_eq!(after.iter().map(|row| row.0).collect::<Vec<_>>(), before.iter().map(|row| row.0).collect::<Vec<_>>());
}

#[test]
fn orphan_and_extensions_survive_restart() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("rede.db");
    let before = {
        let mut c = Connection::open(&path).unwrap();
        init(&c).unwrap();
        let tx = c.transaction().unwrap();
        save(&tx, "orphan", &fixture()).unwrap();
        save(&tx, "empty", &json!({})).unwrap();
        tx.commit().unwrap();
        ids(&c)
    };
    let c = Connection::open(path).unwrap();
    init(&c).unwrap();
    assert_eq!(before.len(), 4);
    assert_eq!(ids(&c), before);
    assert_eq!(load(&c).unwrap(), json!({"orphan":fixture(),"empty":{}}));
}

#[test]
fn preserving_identifiers_across_edits_and_reorders() {
    let c = Connection::open_in_memory().unwrap();
    init(&c).unwrap();
    let mut study = fixture();
    save(&c, "A", &study).unwrap();
    let old = ids(&c);
    study["notes"][0]["body"] = json!("Intro\n## Limits\nEdited\n## Added\nNew\n## Series\n∑");
    study["notes"][0]["title"] = json!("Calculus I");
    study["chats"].as_object_mut().unwrap().remove("note0");
    study["Exam"]["responses"] = json!({"0":"A"});
    study["cards"][0][1] = json!("changed");
    study.as_object_mut().unwrap().remove("draft");
    save(&c, "A", &study).unwrap();
    let added = ids(&c);
    assert_eq!(&old[..2], &added[..2]);
    assert_eq!(&old[2..], &added[3..]);
    study["notes"].as_array_mut().unwrap().swap(0, 1);
    study["notes"][1]["body"] = json!("Intro\n## Series\n∑\n## Limits\nEdited");
    save(&c, "A", &study).unwrap();
    assert_eq!(ids(&c), vec![old[0], old[2], old[1], old[3]]);
    assert_eq!(load(&c).unwrap()["A"], study);
    save(&c, "A", &json!({})).unwrap();
    assert_eq!(load(&c).unwrap()["A"], json!({}));
    assert!(ids(&c).is_empty());
}

#[test]
fn invalid_study_cannot_replace_existing_materials() {
    let c = Connection::open_in_memory().unwrap();
    init(&c).unwrap();
    save(&c, "A", &fixture()).unwrap();
    for invalid in [
        json!(false),
        json!({"chats":null}),
        json!({"notes":[{"title":1}]}),
        json!({"cards":[["missing"]]}),
        json!({"learned":[6]}),
        json!({"Exam":{"index":-1}}),
    ] {
        assert!(save(&c, "A", &invalid).is_err());
    }
    assert_eq!(load(&c).unwrap()["A"], fixture());
}

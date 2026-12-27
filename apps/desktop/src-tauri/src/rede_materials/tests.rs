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

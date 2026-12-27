use super::*;
use crate::{chat, rede_store, study};
use serde_json::{Value, json};

fn setup() -> (tempfile::TempDir, Workspace, CourseId) {
    let dir = tempfile::tempdir().unwrap();
    let ws = Workspace::open(&dir.path().join("sources.db")).unwrap();
    rede_store::init(&ws).unwrap();
    let conn = ws.connection().unwrap();
    study::init(&conn).unwrap();
    chat::init(&conn).unwrap();
    let course = ws.create_course("Course A").unwrap().id;
    (dir, ws, course)
}
fn add(ws: &Workspace, c: CourseId, title: &str, kind: &str, text: &str) -> Source {
    rede_source_add_impl(ws, c, title.into(), kind.into(), text.into()).unwrap()
}
fn retrieve(ws: &Workspace, c: CourseId, q: &str) -> Retrieval {
    rede_retrieve_impl(ws, c, q.into(), None, None).unwrap()
}

#[test]
fn fts5_course_scope_revisions_filters_and_limits_work() {
    let (_d, ws, a) = setup();
    let b = ws.create_course("Course B").unwrap().id;
    let one = add(
        &ws,
        a,
        "Trees",
        "material",
        "Balanced trees reduce lookup height.",
    );
    let two = add(
        &ws,
        b,
        "Trees",
        "material",
        "Balanced trees reduce lookup height.",
    );
    assert_eq!(
        retrieve(&ws, a, "balanced lookup").passages[0].source_id,
        one.id
    );
    assert!(
        retrieve(&ws, a, "balanced lookup")
            .passages
            .iter()
            .all(|p| p.source_id != two.id)
    );
    assert!(
        rede_retrieve_impl(
            &ws,
            a,
            "balanced lookup".into(),
            None,
            Some(vec![two.id.clone()])
        )
        .unwrap()
        .missing
    );
    let boosted = add(
        &ws,
        a,
        "Other",
        "material",
        "balanced trees are included in this example.",
    );
    let picked = rede_retrieve_impl(
        &ws,
        a,
        "example balanced".into(),
        Some("Other".into()),
        None,
    )
    .unwrap();
    assert_eq!(picked.passages[0].source_id, boosted.id);
    for n in 0..7 {
        add(
            &ws,
            a,
            &format!("More {n}"),
            "material",
            "balanced lookup appears in this passage.",
        );
    }
    assert_eq!(retrieve(&ws, a, "balanced lookup").passages.len(), 6);
    let refs = [PassageRef {
        source_id: one.id.clone(),
        revision: 1,
        position: 0,
    }];
    assert!(load(&ws, a, &refs).is_ok());
    assert!(load(&ws, b, &refs).is_err());
    let opened = rede_citation_open_impl(&ws, a, one.id.clone(), 1, 0).unwrap();
    assert_eq!(opened.status, "current");
    assert!(rede_exam_coverage_impl(&ws, a, ConceptId::new()).is_err());
}

#[test]
fn revision_citations_updates_and_tombstones_are_safe() {
    let (_d, ws, c) = setup();
    let src = add(&ws, c, "Notes", "note", "Original statement is useful.");
    let same = rede_source_update_impl(
        &ws,
        c,
        src.id.clone(),
        None,
        Some("Original statement is useful.".into()),
        None,
    )
    .unwrap();
    assert_eq!(same.revision, 1);
    let changed = rede_source_update_impl(
        &ws,
        c,
        src.id.clone(),
        None,
        Some("A replacement explanation.".into()),
        None,
    )
    .unwrap();
    assert_eq!(changed.revision, 2);
    let citation = rede_citation_open_impl(&ws, c, src.id.clone(), 1, 0).unwrap();
    assert_eq!(citation.status, "changed");
    assert_eq!(
        citation.text.as_deref(),
        Some("Original statement is useful.")
    );
    rede_source_remove_impl(&ws, c, src.id.clone()).unwrap();
    assert_eq!(
        rede_citation_open_impl(&ws, c, src.id.clone(), 1, 0)
            .unwrap()
            .status,
        "removed"
    );
    assert!(
        load(
            &ws,
            c,
            &[PassageRef {
                source_id: src.id,
                revision: 2,
                position: 0
            }]
        )
        .is_err()
    );
}

#[test]
fn disabled_removed_outdated_and_duplicate_passages_are_refused() {
    let (_d, ws, c) = setup();
    let src = add(&ws, c, "Source", "material", "Initial passage content.");
    let r = PassageRef {
        source_id: src.id.clone(),
        revision: 1,
        position: 0,
    };
    rede_source_update_impl(&ws, c, src.id.clone(), None, None, Some(false)).unwrap();
    assert!(load(&ws, c, &[r.clone()]).is_err());
    rede_source_update_impl(&ws, c, src.id.clone(), None, None, Some(true)).unwrap();
    rede_source_update_impl(
        &ws,
        c,
        src.id.clone(),
        None,
        Some("Changed passage content.".into()),
        None,
    )
    .unwrap();
    assert!(load(&ws, c, &[r]).is_err());
    let latest = PassageRef {
        source_id: src.id.clone(),
        revision: 2,
        position: 0,
    };
    assert!(load(&ws, c, &[latest.clone(), latest]).is_err());
    let many = vec![
        PassageRef {
            source_id: src.id.clone(),
            revision: 2,
            position: 0
        };
        7
    ];
    assert!(load(&ws, c, &many).is_err());
    rede_source_remove_impl(&ws, c, src.id.clone()).unwrap();
    assert!(
        load(
            &ws,
            c,
            &[PassageRef {
                source_id: src.id,
                revision: 2,
                position: 0
            }]
        )
        .is_err()
    );
}

#[test]
fn fts_query_operators_quotes_stop_words_and_missing_are_safe() {
    let (_d, ws, c) = setup();
    add(
        &ws,
        c,
        "Index",
        "material",
        "A title token and searchable phrase appear here.",
    );
    assert!(retrieve(&ws, c, "title:x OR \"").missing);
    assert!(retrieve(&ws, c, "NEAR(").missing);
    assert!(retrieve(&ws, c, "the and of to").missing);
    assert!(retrieve(&ws, c, "extraterrestrial unrelated vocabulary").missing);
    assert!(!retrieve(&ws, c, "searchable phrase").missing);
}

#[test]
fn unicode_oversized_paragraph_and_protected_blocks_split_correctly() {
    let unicode = "λ界🙂 ".repeat(220);
    let pieces = split(&unicode);
    assert!(pieces.len() > 1);
    assert!(pieces.iter().all(|(_, p)| p.chars().count() <= 800));
    let text = "## Formula\n\n$$\na + b = c\nline two\n$$\n\n```rust\nlet a = 1;\n\nlet b = 2;\n```\n\nTail paragraph.";
    let pieces = split(text);
    assert!(
        pieces
            .iter()
            .any(|(_, p)| p.contains("$$\na + b = c\nline two\n$$"))
    );
    assert!(
        pieces
            .iter()
            .any(|(_, p)| p.contains("```rust\nlet a = 1;\n\nlet b = 2;\n```"))
    );
    assert!(pieces.iter().all(|(section, _)| section == "Formula"));
}

fn pilot(ws: &Workspace, c: CourseId) -> (ConceptId, String) {
    study::load_pilot_with_longer_diagnostic(ws, c, 0).unwrap();
    let view = study::change(ws, c, None).unwrap();
    let id: ConceptId = serde_json::from_value(view["concepts"][0]["id"].clone()).unwrap();
    let title = view["concepts"][0]["title"].as_str().unwrap().to_owned();
    (id, title)
}
fn edit_concept(ws: &Workspace, c: CourseId, edit: impl FnOnce(&mut Value)) {
    let db = ws.connection().unwrap();
    let mut raw: String = db
        .query_row(
            "SELECT document FROM desktop_study WHERE course_id=?1",
            [c.to_string()],
            |r| r.get(0),
        )
        .unwrap();
    let mut v: Value = serde_json::from_str(&raw).unwrap();
    edit(&mut v);
    raw = v.to_string();
    db.execute(
        "UPDATE desktop_study SET document=?1 WHERE course_id=?2",
        params![raw, c.to_string()],
    )
    .unwrap();
}

#[test]
fn guides_sync_edit_delete_and_never_index_assessment_keys() {
    let (_d, ws, c) = setup();
    let (id, title) = pilot(&ws, c);
    let list = rede_sources_impl(&ws, c).unwrap();
    let guide = list.iter().find(|s| s.kind == "guide").unwrap();
    assert_eq!(guide.title, title);
    edit_concept(&ws, c, |v| {
        v["concepts"][0]["body"] = json!("Guide body phrase retrieval.");
        v["concepts"][0]["course_exam_question"] = json!({"id":"private","prompt":"PRIVATE QUESTION","choices":[],"points":1,"key":{"type":"exact","value":"SECRET ANSWER KEY"},"feedback":"PRIVATE FEEDBACK","diagram":null,"check":null});
    });
    let next = rede_sources_impl(&ws, c)
        .unwrap()
        .into_iter()
        .find(|s| s.id == guide.id)
        .unwrap();
    assert_eq!(next.revision, 2);
    assert!(
        retrieve(&ws, c, "retrieval")
            .passages
            .iter()
            .any(|p| p.kind == "guide")
    );
    assert!(retrieve(&ws, c, "SECRET ANSWER KEY").missing);
    edit_concept(&ws, c, |v| {
        v["concepts"].as_array_mut().unwrap().remove(0);
    });
    let _ = rede_sources_impl(&ws, c).unwrap();
    let status = rede_citation_open_impl(&ws, c, guide.id.clone(), 2, 0).unwrap();
    assert_eq!(status.status, "removed");
    assert!(rede_exam_coverage_impl(&ws, c, id).is_err());
}

#[test]
fn notes_and_past_papers_are_excluded_from_exam_evidence_and_coverage() {
    let (_d, ws, c) = setup();
    add(&ws, c, "Notes", "note", "Graph traversal evidence.");
    add(&ws, c, "Paper", "past_paper", "Graph traversal evidence.");
    assert!(evidence(&ws, c, "graph traversal", 6).unwrap().is_empty());
}

#[test]
fn guide_is_enabled_only_and_source_input_limits_are_checked() {
    let (_d, ws, c) = setup();
    assert!(rede_source_add_impl(&ws, c, " ".into(), "material".into(), "x".into()).is_err());
    assert!(rede_source_add_impl(&ws, c, "x".repeat(161), "material".into(), "x".into()).is_err());
    assert!(rede_source_add_impl(&ws, c, "ok".into(), "bad".into(), "x".into()).is_err());
    assert!(rede_source_add_impl(&ws, c, "ok".into(), "note".into(), " \n".into()).is_err());
    assert!(rede_source_add_impl(&ws, c, "ok".into(), "note".into(), "x".repeat(400_001)).is_err());
}

#[test]
fn every_public_operation_observes_the_running_mock_lock() {
    let (_d, ws, c) = setup();
    let (_id, _title) = pilot(&ws, c);
    let base = add(&ws, c, "Material", "material", "Exam evidence available.");
    let view = study::change(&ws, c, None).unwrap();
    let exam = view["activities"]
        .as_array()
        .unwrap()
        .iter()
        .find(|a| a["kind"] == "exam")
        .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    study::change(&ws, c, Some(study::Action::Start { activity_id: exam })).unwrap();
    let reference = PassageRef {
        source_id: base.id.clone(),
        revision: 1,
        position: 0,
    };
    assert!(rede_sources_impl(&ws, c).is_err());
    assert!(rede_source_add_impl(&ws, c, "x".into(), "note".into(), "y".into()).is_err());
    assert!(rede_source_update_impl(&ws, c, base.id.clone(), None, None, Some(false)).is_err());
    assert!(rede_source_remove_impl(&ws, c, base.id.clone()).is_err());
    assert!(rede_retrieve_impl(&ws, c, "evidence".into(), None, None).is_err());
    assert!(rede_citation_open_impl(&ws, c, base.id.clone(), 1, 0).is_err());
    assert!(rede_exam_coverage_impl(&ws, c, ConceptId::new()).is_err());
    assert!(load(&ws, c, &[reference]).is_err());
    assert!(evidence(&ws, c, "evidence", 6).is_err());
}

#[test]
fn coverage_reports_missing_subtopics_and_excludes_notes_and_papers() {
    let (_d, ws, c) = setup();
    let (concept, title) = pilot(&ws, c);
    edit_concept(&ws, c, |v| {
        v["roadmap"].as_array_mut().unwrap().push(json!({"title":title,"summary":"","subtopics":["rare subtopic zirconium","second topic tungsten"]}));
    });
    add(
        &ws,
        c,
        "Private note",
        "note",
        "rare subtopic zirconium tungsten",
    );
    add(
        &ws,
        c,
        "Paper",
        "past_paper",
        "rare subtopic zirconium tungsten",
    );
    let coverage = rede_exam_coverage_impl(&ws, c, concept).unwrap();
    assert_eq!(coverage.topics.len(), 2);
    assert!(coverage.topics.iter().all(|t| t.missing));
    assert!(!coverage.ready);
}

#[test]
fn deleted_and_revised_material_stays_course_isolated_for_citations() {
    let (_d, ws, a) = setup();
    let b = ws.create_course("Other").unwrap().id;
    let src = add(&ws, a, "Scoped", "material", "Course alpha evidence.");
    assert!(rede_citation_open_impl(&ws, b, src.id.clone(), 1, 0).is_err());
    assert!(
        load(
            &ws,
            b,
            &[PassageRef {
                source_id: src.id.clone(),
                revision: 1,
                position: 0
            }]
        )
        .is_err()
    );
    let other = add(&ws, b, "Scoped", "material", "Course beta evidence.");
    assert_eq!(
        rede_citation_open_impl(&ws, b, other.id, 1, 0)
            .unwrap()
            .status,
        "current"
    );
}

#[test]
fn coverage_cannot_borrow_a_near_identical_other_course_source() {
    let (_d, ws, a) = setup();
    let b = ws.create_course("Other").unwrap().id;
    let (concept, _) = pilot(&ws, a);
    pilot(&ws, b);
    let db = ws.connection().unwrap();
    let raw: String = db
        .query_row(
            "SELECT document FROM desktop_study WHERE course_id=?1",
            [a.to_string()],
            |r| r.get(0),
        )
        .unwrap();
    let mut doc: Value = serde_json::from_str(&raw).unwrap();
    doc["concepts"][0]["id"] = json!(concept);
    doc["roadmap"] = json!([{"title":doc["concepts"][0]["title"],"summary":"","subtopics":["rare zirconium objective"]}]);
    db.execute(
        "UPDATE desktop_study SET document=?1 WHERE course_id=?2",
        params![doc.to_string(), b.to_string()],
    )
    .unwrap();
    add(
        &ws,
        a,
        "Lecture",
        "material",
        "rare zirconium objective evidence.",
    );
    let coverage = rede_exam_coverage_impl(&ws, b, concept).unwrap();
    assert_eq!(coverage.topics.len(), 1);
    assert!(coverage.topics[0].missing);
    assert!(rede_exam_coverage_impl(&ws, a, concept).is_ok());
}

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
            &format!("balanced lookup appears in passage {n}."),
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
    let literal = retrieve(&ws, c, "title:x OR \"");
    assert_eq!(literal.passages.len(), 1);
    assert_eq!(literal.passages[0].title, "Index");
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
fn source_lock_fails_closed_if_another_course_cannot_be_checked() {
    let (_d, ws, course) = setup();
    let other = ws.create_course("Private course title").unwrap().id;
    ws.connection().unwrap().execute("INSERT INTO desktop_study(course_id, document) VALUES(?1, ?2)", params![other.to_string(), "not valid json"]).unwrap();
    let error = rede_sources_impl(&ws, course).unwrap_err();
    assert!(!error.contains("Private course title"));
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

#[test]
fn guide_restoration_keeps_revision_and_choice_and_unchanged_sync_does_not_write() {
    let (_d, ws, c) = setup();
    pilot(&ws, c);
    let guide = rede_sources_impl(&ws, c).unwrap().into_iter().find(|s| s.kind == "guide").unwrap();
    rede_source_update_impl(&ws, c, guide.id.clone(), None, None, Some(false)).unwrap();
    let db = ws.connection().unwrap();
    db.execute("UPDATE rede_sources SET updated_at='sentinel' WHERE id=?1", [&guide.id]).unwrap();
    rede_sources_impl(&ws, c).unwrap();
    let timestamp: String = db.query_row("SELECT updated_at FROM rede_sources WHERE id=?1", [&guide.id], |r| r.get(0)).unwrap();
    assert_eq!(timestamp, "sentinel");
    let mut saved = Value::Null;
    edit_concept(&ws, c, |v| saved = v["concepts"].as_array_mut().unwrap().remove(0));
    rede_sources_impl(&ws, c).unwrap();
    saved["body"] = json!("A different restored guide.");
    edit_concept(&ws, c, |v| v["concepts"].as_array_mut().unwrap().push(saved));
    let restored = rede_sources_impl(&ws, c).unwrap().into_iter().find(|s| s.id == guide.id).unwrap();
    assert!(restored.revision > guide.revision);
    assert!(!restored.enabled);
    assert!(rede_citation_open_impl(&ws, c, guide.id.clone(), guide.revision, 0).is_err());
    rede_source_update_impl(&ws, c, guide.id.clone(), None, None, Some(true)).unwrap();
    assert_ne!(rede_citation_open_impl(&ws, c, guide.id, guide.revision, 0).unwrap().status, "current");
}

#[test]
fn old_revisions_are_absent_from_fts_but_retained_for_citations() {
    let (_d, ws, c) = setup();
    let src = add(&ws, c, "Lecture", "material", "Original searchable material.");
    rede_source_update_impl(&ws, c, src.id.clone(), None, Some("Replacement searchable material.".into()), None).unwrap();
    let db = ws.connection().unwrap();
    let old: i64 = db.query_row("SELECT count(*) FROM rede_source_fts WHERE source_id=?1 AND revision=1", [&src.id], |r| r.get(0)).unwrap();
    assert_eq!(old, 0);
    assert_eq!(rede_citation_open_impl(&ws, c, src.id, 1, 0).unwrap().status, "changed");
}

#[test]
fn evidence_rejects_a_single_incidental_word() {
    let (_d, ws, c) = setup();
    add(&ws, c, "Lecture", "material", "Graph trees are useful.");
    assert!(evidence(&ws, c, "graph zirconium tungsten", 6).unwrap().is_empty());
}

#[test]
fn oversized_unicode_and_code_respect_character_and_line_boundaries() {
    let text = "界".repeat(1601);
    let parts = split(&text);
    assert!(parts.iter().all(|(_, p)| p.chars().count() <= 800));
    assert_eq!(parts.into_iter().map(|(_, p)| p).collect::<String>(), text);
    let block = format!("```rust\n{}```", "let x = 1;\n".repeat(150));
    let parts = split(&block);
    assert!(parts.iter().all(|(_, p)| p.chars().count() <= 800));
    assert!(parts.iter().skip(1).all(|(_, p)| p.starts_with("let ") || p.starts_with("```")));
    let math = format!("$$\n{}$$", "a + b = c\n".repeat(150));
    let parts = split(&math);
    assert!(parts.iter().all(|(_, p)| p.chars().count() <= 800));
    assert!(parts.iter().skip(1).all(|(_, p)| p.starts_with("a + b") || p.starts_with("$$")));
}

#[test]
fn rede_retrieval_pilot() {
    let data: Value = serde_json::from_str(include_str!("pilot.json")).unwrap();
    let (_d, ws, first) = setup();
    let second = ws.create_course("Ecology").unwrap().id;
    let courses = [first, second];
    let mut ids = Vec::new();
    for (index, course) in data["courses"].as_array().unwrap().iter().enumerate() {
        let mut sources = Vec::new();
        for source in course["sources"].as_array().unwrap() {
            sources.push(add(&ws, courses[index], source["title"].as_str().unwrap(), "material", source["text"].as_str().unwrap()).id);
        }
        ids.push(sources);
    }
    let deleted = add(&ws, first, "Deleted", "material", "quantum entanglement photon");
    rede_source_remove_impl(&ws, first, deleted.id.clone()).unwrap();
    for held in [false, true] {
        let mut hits = 0;
        let mut answerable = 0;
        let mut abstained = 0;
        let mut unanswerable = 0;
        let mut elapsed = Vec::new();
        for case in data["questions"].as_array().unwrap().iter().filter(|case| case["held"].as_bool().unwrap_or(false) == held) {
            let index = case["course"].as_u64().unwrap() as usize;
            let start = std::time::Instant::now();
            let result = retrieve(&ws, courses[index], case["query"].as_str().unwrap());
            elapsed.push(start.elapsed().as_micros());
            assert!(result.passages.iter().all(|p| ids[index].contains(&p.source_id) && p.source_id != deleted.id && !p.text.contains("SECRET ANSWER KEY")));
            if let Some(expected) = case["expected"].as_str() {
                answerable += 1;
                hits += usize::from(result.passages.iter().any(|p| p.title == expected));
            } else {
                unanswerable += 1;
                abstained += usize::from(result.missing);
            }
        }
        elapsed.sort_unstable();
        println!("pilot held={held}: top-six {hits}/{answerable}; nothing found {abstained}/{unanswerable}; median {} us; worst {} us; cross-course/deleted/answer-key 0", elapsed[elapsed.len()/2], elapsed.last().unwrap());
        assert!(hits * 2 >= answerable, "pilot retrieved fewer than half of the expected passages");
        assert_eq!(abstained, unanswerable, "pilot returned unsupported evidence");
    }
    pilot(&ws, first);
    edit_concept(&ws, first, |v| {
        v["concepts"][0]["course_exam_question"] = json!({"id":"private","prompt":"SECRET PRIVATE PROMPT","choices":[],"points":1,"key":{"type":"exact","value":"SECRET ANSWER KEY"},"feedback":"SECRET PRIVATE FEEDBACK","diagram":null,"check":null});
    });
    assert!(retrieve(&ws, first, "SECRET ANSWER KEY").missing);
}

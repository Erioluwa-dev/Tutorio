use super::*;

fn plan() -> GeneratedPlan {
    let questions: Vec<Value> = (0..5).map(|i| json!({
        "prompt": format!("Question {i}?"), "choices": ["Yes", "No"],
        "correct_index": 0, "feedback": "SECRET_FEEDBACK", "evidence": ["E1"]
    })).collect();
    let artifact = json!({"kind":"create_quiz", "draft":{"title":"Guide", "questions":questions}});
    let passage = crate::rede::Passage { source_id:"s".into(), revision:1, position:0,
        title:"Guide".into(), kind:"guide".into(), section:"Basics".into(), text:"SECRET_EVIDENCE".into() };
    GeneratedPlan::from_assessment(&[artifact], study::Assessment::Quiz, "Guide", 5, &[("E1".into(), passage)]).unwrap()
}

#[test]
fn checker_subset_excludes_key_feedback_and_evidence() {
    let plan = plan();
    let blind = plan.blind_subset(&[0]).to_string();
    assert!(blind.contains("Question 0?"));
    for secret in ["correct_index", "feedback", "SECRET_FEEDBACK", "E1", "SECRET_EVIDENCE"] {
        assert!(!blind.contains(secret), "{secret}");
    }
}

#[test]
fn role_selection_and_missing_answers_are_disputed() {
    for (lead, checker) in [("claude", "claude"), ("claude", "codex")] {
        assert!(roles::validate_role_pair(lead, Some(checker), true, true).is_ok());
        assert_eq!(roles::reviewer(Some(checker)).unwrap(), checker);
        let mut plan = plan();
        assert_eq!(plan.record_blind(checker, &[0, 1], &[Some(0), None]), vec![1]);
    }
    assert!(roles::reviewer(None).is_err());
    assert!(roles::reviewer(Some("local")).is_err());
}

#[test]
fn effort_arguments_match_agent_support() {
    use crate::levels::{self, Level};
    for agent in ["claude", "codex", "antigravity"] {
        assert!(levels::supported(agent));
        assert!(levels::args(agent, Level::Auto).is_empty());
        assert!(!levels::args(agent, Level::Low).is_empty());
        assert_ne!(levels::args(agent, Level::Low), levels::args(agent, Level::High));
    }
    assert!(!levels::supported("opencode"));
    assert!(levels::args("opencode", Level::Low).is_empty());
}

#[cfg(unix)]
#[tokio::test]
async fn fake_agents_receive_model_effort_and_separate_workspaces() {
    use std::os::unix::fs::PermissionsExt;
    use crate::levels::Level;
    let dir = tempfile::tempdir().unwrap();
    let script = dir.path().join("agent");
    let log = dir.path().join("calls");
    let body = format!("#!/bin/sh\ncat >/dev/null\nprintf 'WORKDIR=%s\\n' \"$PWD\" >> '{}'\nprintf '%s\\n' \"$@\" >> '{}'\nprintf '%s\\n' '{{\"type\":\"result\",\"result\":\"ok\",\"response\":\"ok\",\"status\":\"SUCCESS\"}}'\n", log.display(), log.display());
    std::fs::write(&script, body).unwrap();
    std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o700)).unwrap();
    for agent in ["claude", "codex", "antigravity", "opencode"] {
        let level = if agent == "opencode" { Level::Auto } else { Level::Low };
        agents::run_test_executable(agent, &script, "hello", level, Some("example-model")).await.unwrap();
        let captured = std::fs::read_to_string(&log).unwrap();
        assert!(captured.contains("example-model"), "{agent}");
        if agent != "opencode" { assert!(captured.contains("low"), "{agent}"); }
        std::fs::write(&log, "").unwrap();
    }
    for _ in 0..2 {
        agents::run_test_executable("codex", &script, "hello", Level::Low, None).await.unwrap();
    }
    let captured = std::fs::read_to_string(&log).unwrap();
    let directories: Vec<_> = captured.lines().filter(|line| line.starts_with("WORKDIR=")).collect();
    assert!(directories.len() >= 2);
    assert_ne!(directories[0], directories[1]);
}

#[cfg(unix)]
fn executable(path: &std::path::Path, body: &str) {
    use std::os::unix::fs::PermissionsExt;
    std::fs::write(path, format!("#!/bin/sh\n{body}\n")).unwrap();
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o700)).unwrap();
}

#[cfg(unix)]
#[tokio::test]
async fn production_assessment_checker_prompt_and_save_gate() {
    let dir = tempfile::tempdir().unwrap();
    let ws = Workspace::open(&dir.path().join("db")).unwrap();
    init(&ws.connection().unwrap()).unwrap();
    study::init(&ws.connection().unwrap()).unwrap();
    crate::chat::init(&ws.connection().unwrap()).unwrap();
    crate::rede_store::init(&ws).unwrap();
    let course = ws.create_course("Marker course").unwrap().id;
    let title = "TOPICSECRETZEBRA";
    study::install_roadmap(&ws, course, ("Marker course", ""), vec![study::RoadmapItem {
        title: title.into(), summary: "Summary".into(), subtopics: vec![title.into()],
    }]).unwrap();
    let context = study::generation_context(&ws, course).unwrap();
    let note = json!({"kind":"create_note", "draft":{"title":title, "summary":"GUIDESECRETOTTER", "body":"## TOPICSECRETZEBRA\n\nGUIDESECRETOTTER", "example":"Example."}});
    let view = study::install_note(&ws, course, &context, &[note], title).unwrap();
    let concept = serde_json::from_value(view["concepts"][0]["id"].clone()).unwrap();
    let council = Council { lead: "codex".into(), checker: Some("opencode".into()), thinking: Level::Auto, activity: vec![], handoffs: vec![], approvals: vec![] };
    ws.connection().unwrap().execute("INSERT INTO desktop_council(id, document) VALUES (1, ?1)", [serde_json::to_string(&council).unwrap()]).unwrap();

    let count = study::Assessment::Quiz.count();
    let answers = |choice: usize| format!("printf '%s\\n' '{{\"response\":\"{}\"}}'", json!(vec![choice; count]));
    let questions: Vec<Value> = (0..count).map(|i| json!({"prompt":format!("QUESTIONMARKER{i}?"), "choices":["CHOICEALPHA", "CHOICEBETA"], "correct_index":0, "feedback":"FEEDBACKSECRETMOOSE", "evidence":["E1"]})).collect();
    let initial = json!({"kind":"create_quiz", "draft":{"title":title, "questions":questions}});
    let replacements: Vec<Value> = (0..count).map(|i| json!({"number":i+1, "prompt":format!("REPAIREDQUESTION{i}?"), "choices":["CHOICEALPHA", "CHOICEBETA"], "correct_index":0, "feedback":"FEEDBACKSECRETMOOSE", "evidence":["E1"]})).collect();
    let repair = json!({"kind":"replace_questions", "draft":{"questions":replacements}});
    let initial_path = dir.path().join("initial");
    let repair_path = dir.path().join("repair");
    std::fs::write(&initial_path, format!("{initial}\n")).unwrap();
    std::fs::write(&repair_path, format!("{repair}\n")).unwrap();
    let lead_log = dir.path().join("lead.log");
    let check_log = dir.path().join("check.log");
    let lead = dir.path().join("lead");
    let checker = dir.path().join("checker");
    executable(&lead, &format!("input=$(cat)\nprintf '%s\\n' \"$input\" >> '{}'\ncase \"$input\" in *replace_questions*) cat '{}' > \"$TUTORIO_AUTHORING_RECEIPTS\" ;; *) cat '{}' > \"$TUTORIO_AUTHORING_RECEIPTS\" ;; esac\nprintf '%s\\n' 'LEADREPLYSECRETWHALE'", lead_log.display(), repair_path.display(), initial_path.display()));
    let doc = || -> String { ws.connection().unwrap().query_row("SELECT document FROM desktop_study WHERE course_id = ?1", [course.to_string()], |r| r.get(0)).unwrap() };
    let before = doc();
    for (mode, response) in [("exit", "exit 1".to_owned()), ("short", "printf '%s\\n' '{\"response\":\"[0]\"}'".to_owned()), ("disagree", answers(1)), ("success", answers(0))] {
        std::fs::write(&check_log, "").unwrap();
        std::fs::write(&lead_log, "").unwrap();
        executable(&checker, &format!("printf '%s\\n' \"$@\" >> '{}'\ncat >> '{}'\n{response}", check_log.display(), check_log.display()));
        let result = agents::with_test_probes(&[("codex", lead.clone()), ("opencode", checker.clone())], async {
            generate_assessment(&ws, course, concept, study::Assessment::Quiz).await
        }).await;
        let lead_input = std::fs::read_to_string(&lead_log).unwrap();
        let checker_input = std::fs::read_to_string(&check_log).unwrap();
        assert!(lead_input.contains("GUIDESECRETOTTER"), "lead was not reached: {mode}");
        assert!(checker_input.contains("QUESTIONMARKER0") && checker_input.contains("CHOICEALPHA") && checker_input.contains("CHOICEBETA"), "checker was not reached: {mode}: {result:?}\nchecker input: {checker_input}");
        for secret in ["key", "correct_index", "feedback", "evidence", "FEEDBACKSECRETMOOSE", "GUIDESECRETOTTER", "TOPICSECRETZEBRA", "LEADREPLYSECRETWHALE", "E1"] {
            assert!(!checker_input.contains(secret), "checker received {secret} in {mode}");
        }
        if mode == "success" { assert!(result.is_ok(), "{result:?}"); assert_ne!(before, doc()); }
        else { assert!(result.is_err(), "{mode}"); assert_eq!(before, doc(), "{mode}"); }
        if mode == "disagree" {
            assert!(lead_input.contains("replace_questions"));
            assert!(checker_input.contains("REPAIREDQUESTION0"));
        }
    }
}

#[cfg(target_os = "linux")]
#[tokio::test]
async fn cancellation_kills_only_its_own_real_child() {
    use tauri::Manager;
    use std::time::Duration;
    let dir = tempfile::tempdir().unwrap();
    let ws = Workspace::open(&dir.path().join("db")).unwrap();
    crate::chat::init(&ws.connection().unwrap()).unwrap();
    study::init(&ws.connection().unwrap()).unwrap();
    let app = tauri::test::mock_app();
    app.manage(ws);
    let binary = dir.path().join("codex");
    let stop_pid = dir.path().join("stop.pid");
    let keep_pid = dir.path().join("keep.pid");
    let release = dir.path().join("release");
    executable(&binary, &format!("input=$(cat)\ncase \"$input\" in *STOPREQUEST*) printf '%s' $$ > '{}' ;; *) printf '%s' $$ > '{}' ;; esac\nwhile [ ! -f '{}' ]; do sleep 0.05; done\nprintf 'done\\n'", stop_pid.display(), keep_pid.display(), release.display()));
    let state = app.state::<Workspace>();
    let one = crate::rede::rede_chat(state.clone(), "codex".into(), None, Level::Low, "STOPREQUEST".into(), vec![], Some("routing-stop-process".into()));
    let two = crate::rede::rede_chat(state, "codex".into(), None, Level::Low, "KEEPREQUEST".into(), vec![], Some("routing-keep-process".into()));
    let driver = async {
        tokio::time::timeout(Duration::from_secs(10), async {
            while std::fs::read_to_string(&stop_pid).unwrap_or_default().trim().is_empty() || std::fs::read_to_string(&keep_pid).unwrap_or_default().trim().is_empty() { tokio::time::sleep(Duration::from_millis(20)).await; }
        }).await.expect("fake processes did not start");
        let stopped = std::fs::read_to_string(&stop_pid).unwrap();
        let kept = std::fs::read_to_string(&keep_pid).unwrap();
        let stopped_proc = std::path::PathBuf::from(format!("/proc/{}", stopped.trim()));
        let kept_proc = std::path::PathBuf::from(format!("/proc/{}", kept.trim()));
        assert!(stopped_proc.exists() && kept_proc.exists());
        assert!(crate::rede::rede_cancel("routing-stop-process".into()));
        tokio::time::timeout(Duration::from_secs(10), async {
            while stopped_proc.exists() { tokio::time::sleep(Duration::from_millis(20)).await; }
        }).await.expect("cancelled process did not exit");
        assert!(kept_proc.exists(), "other process exited on cancellation");
        std::fs::write(&release, "go").unwrap();
    };
    agents::with_test_probes(&[("codex", binary)], async {
        let (a, b, ()) = tokio::join!(one, two, driver);
        assert_eq!(a.unwrap_err(), "Request cancelled.");
        assert_eq!(b.unwrap(), "done");
    }).await;
}

#[cfg(unix)]
#[tokio::test]
async fn chat_rejects_bad_inputs_before_starting_a_process() {
    use tauri::Manager;
    let dir = tempfile::tempdir().unwrap();
    let ws = Workspace::open(&dir.path().join("db")).unwrap();
    crate::chat::init(&ws.connection().unwrap()).unwrap();
    study::init(&ws.connection().unwrap()).unwrap();
    let app = tauri::test::mock_app();
    app.manage(ws);
    let binary = dir.path().join("fake");
    let marker = dir.path().join("started");
    executable(&binary, &format!("touch '{}'", marker.display()));
    agents::with_test_probes(&[("opencode", binary.clone()), ("codex", binary)], async {
        for (agent, model, effort) in [("opencode", None, Level::Low), ("codex", Some("--invalid"), Level::Auto), ("unknown", None, Level::Auto)] {
            let result = crate::rede::rede_chat(app.state::<Workspace>(), agent.into(), model.map(str::to_owned), effort, "Hello".into(), vec![], None).await;
            assert!(result.is_err(), "{agent}");
            assert!(!marker.exists(), "a process started for {agent}");
        }
    }).await;
}

#[cfg(unix)]
#[tokio::test]
async fn council_opencode_low_effort_has_no_effort_flag() {
    let dir = tempfile::tempdir().unwrap();
    let binary = dir.path().join("fake");
    let args = dir.path().join("args");
    executable(&binary, &format!("printf '%s\\n' \"$@\" > '{}'\nprintf '%s\\n' '{{\"response\":\"ok\"}}'", args.display()));
    let ws = Workspace::open(&dir.path().join("db")).unwrap();
    init(&ws.connection().unwrap()).unwrap();
    let council = Council { lead: "opencode".into(), checker: Some("opencode".into()), thinking: Level::Low, activity: vec![], handoffs: vec![], approvals: vec![] };
    ws.connection().unwrap().execute("INSERT INTO desktop_council(id, document) VALUES (1, ?1)", [serde_json::to_string(&council).unwrap()]).unwrap();
    agents::with_test_probes(&[("opencode", binary)], async {
        run_agent(&ws, "opencode", "hello", None, &[]).await.unwrap();
    }).await;
    let args = std::fs::read_to_string(args).unwrap();
    assert!(!args.contains("--effort") && !args.contains("--variant") && !args.contains("low"));
}

#[cfg(unix)]
#[tokio::test]
async fn a_used_up_allowance_is_not_reported_as_a_sign_in_problem() {
    let dir = tempfile::tempdir().unwrap();
    let binary = dir.path().join("opencode");
    for (event, expected) in [
        (r#"{"type":"error","error":{"type":"provider.free-limit","message":"Free usage limit reached.","status":429,"retryAfterMs":4209000}}"#,
            "OpenCode has reached its usage limit. Try again in about 71 min, or choose another agent."),
        (r#"{"type":"error","error":{"message":"Rate limit exceeded"}}"#,
            "OpenCode has reached its usage limit. Try again later, or choose another agent."),
        (r#"{"type":"error","error":{"message":"SECRET provider detail","status":401}}"#,
            "OpenCode returned an error. Check that it is signed in and available."),
        ("not json", "OpenCode returned an error. Check that it is signed in and available."),
    ] {
        executable(&binary, &format!("printf '%s\\n' '{event}'\nexit 1"));
        let error = agents::run_test_executable("opencode", &binary, "hello", Level::Auto, None).await.unwrap_err();
        assert_eq!(error, expected);
    }
}

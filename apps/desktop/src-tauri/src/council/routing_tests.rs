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
    let body = format!("#!/bin/sh\nprintf 'WORKDIR=%s\\n' \"$PWD\" >> '{}'\nprintf '%s\\n' \"$@\" >> '{}'\nprintf '%s\\n' '{{\"type\":\"result\",\"result\":\"ok\",\"response\":\"ok\",\"status\":\"SUCCESS\"}}'\n", log.display(), log.display());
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

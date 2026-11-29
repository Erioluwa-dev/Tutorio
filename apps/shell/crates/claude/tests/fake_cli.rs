#![allow(clippy::expect_used)] // test code: a failed expect is the failure message

//! The driver and solver against a fake `claude` script that validates the flags it receives.

use std::path::PathBuf;
use std::time::Duration;

use claude::{AgentConfig, Auth, ClaudeDriver, ClaudeSolver};
use contracts::{
    AgentDriver, AgentEvent, AgentKind, AgentSession, DriverConfig, McpEndpoint, SolveRequest,
    Solver, ToolStatus,
};
use tokio::sync::mpsc::{UnboundedReceiver, unbounded_channel};

fn script_py() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("testdata/fake_claude.py")
}

#[cfg(unix)]
fn script() -> String {
    script_py().to_string_lossy().into_owned()
}

/// Windows cannot run a `.py` file through its shebang, so the fake is wrapped in a `.cmd` shim,
/// the same shape npm uses for real CLIs.
#[cfg(windows)]
fn script() -> String {
    let python = contracts::exe::find_program(contracts::exe::PYTHON).expect("python on PATH");
    let shim = std::env::temp_dir().join(format!("fake-claude-{}.cmd", uuid::Uuid::new_v4()));
    let body = format!(
        "@\"{}\" -u \"{}\" %*
",
        python.display(),
        script_py().display()
    );
    std::fs::write(&shim, body).expect("write shim");
    shim.to_string_lossy().into_owned()
}

fn config(env: Vec<(String, String)>) -> DriverConfig {
    DriverConfig {
        kind: AgentKind::Claude,
        program: Some(script()),
        args: vec![],
        model: Some("sonnet".into()),
        system_prompt: "BE A TUTOR".into(),
        cwd: std::env::temp_dir(),
        mcp: McpEndpoint {
            name: "tutorio".into(),
            url: "http://127.0.0.1:9/mcp".into(),
            bearer_token: "tok".into(),
        },
        env,
    }
}

async fn next(rx: &mut UnboundedReceiver<AgentEvent>) -> AgentEvent {
    match tokio::time::timeout(Duration::from_secs(15), rx.recv()).await {
        Ok(Some(e)) => e,
        other => panic!("no event: {other:?}"),
    }
}

async fn turn(rx: &mut UnboundedReceiver<AgentEvent>) -> Vec<AgentEvent> {
    let mut out = Vec::new();
    loop {
        let e = next(rx).await;
        let end = matches!(e, AgentEvent::TurnEnded { .. } | AgentEvent::Failed { .. });
        out.push(e);
        if end {
            return out;
        }
    }
}

fn text_of(evs: &[AgentEvent]) -> String {
    evs.iter()
        .filter_map(|e| {
            if let AgentEvent::Text { delta } = e {
                Some(delta.as_str())
            } else {
                None
            }
        })
        .collect()
}

fn start(
    driver: ClaudeDriver,
    cfg: DriverConfig,
) -> (Box<dyn AgentSession>, UnboundedReceiver<AgentEvent>) {
    let (tx, rx) = unbounded_channel();
    (driver.start(cfg, tx).expect("start fake claude"), rx)
}

#[tokio::test]
async fn full_turn_replays_recorded_stream() {
    let (mut s, mut rx) = start(
        ClaudeDriver::new().with_config(AgentConfig::default()),
        config(vec![]),
    );
    s.send("hi".into()).expect("send");
    let evs = turn(&mut rx).await;
    assert_eq!(
        evs[0],
        AgentEvent::Started {
            session_id: "sess-abc".into()
        }
    );
    assert!(evs.contains(&AgentEvent::Thought {
        delta: "Plan the lesson.".into()
    }));
    // The final `assistant` text block must not duplicate the streamed deltas.
    assert_eq!(
        text_of(&evs),
        "Hello learner. key=absent tok=absent resume=none"
    );
    assert!(evs.contains(&AgentEvent::ToolCall {
        id: "toolu_1".into(),
        title: "next_action".into(),
        status: ToolStatus::Running
    }));
    assert!(evs.contains(&AgentEvent::ToolCall {
        id: "toolu_1".into(),
        title: "next_action".into(),
        status: ToolStatus::Completed
    }));
    assert_eq!(
        evs.last(),
        Some(&AgentEvent::TurnEnded {
            stop_reason: "end_turn".into(),
            cost_usd: Some(0.0042)
        })
    );

    // The process stays alive for a second turn.
    s.send("again".into()).expect("send");
    let evs = turn(&mut rx).await;
    assert!(matches!(evs.last(), Some(AgentEvent::TurnEnded { .. })));
    s.cancel().expect("interrupt is accepted");
    s.shutdown();
}

#[tokio::test]
async fn login_mode_removes_api_key_variables_even_if_requested() {
    let env = vec![("ANTHROPIC_API_KEY".into(), "sk-should-not-reach".into())];
    let (mut s, mut rx) = start(
        ClaudeDriver::new().with_config(AgentConfig::default()),
        config(env),
    );
    s.send("hi".into()).expect("send");
    let t = text_of(&turn(&mut rx).await);
    assert!(t.contains("key=absent"), "{t}");
    s.shutdown();
}

#[tokio::test]
async fn api_key_mode_passes_the_named_variable() {
    let cfg = AgentConfig {
        auth: Auth::ApiKey {
            env_name: "PATH".into(),
        },
        model: None,
        claude_bin: None,
    };
    let (mut s, mut rx) = start(ClaudeDriver::new().with_config(cfg), config(vec![]));
    s.send("hi".into()).expect("send");
    let t = text_of(&turn(&mut rx).await);
    assert!(t.contains("key=present"), "{t}");
    s.shutdown();
}

#[tokio::test]
async fn resume_flag_is_passed() {
    let (mut s, mut rx) = start(
        ClaudeDriver::new()
            .with_config(AgentConfig::default())
            .with_resume("sess-old"),
        config(vec![]),
    );
    s.send("hi".into()).expect("send");
    assert!(text_of(&turn(&mut rx).await).contains("resume=sess-old"));
    s.shutdown();
}

#[tokio::test]
async fn disconnected_tutor_server_fails_clearly() {
    let env = vec![("FAKE_CLAUDE_MCP_STATUS".into(), "failed".into())];
    let (mut s, mut rx) = start(
        ClaudeDriver::new().with_config(AgentConfig::default()),
        config(env),
    );
    s.send("hi".into()).expect("send");
    match next(&mut rx).await {
        AgentEvent::Failed { message } => assert!(
            message.contains("tutor tool server") && message.contains("failed"),
            "{message}"
        ),
        other => panic!("expected Failed, got {other:?}"),
    }
    s.shutdown();
}

#[tokio::test]
async fn crash_becomes_failed_with_stderr() {
    let env = vec![("FAKE_CLAUDE_CRASH".into(), "1".into())];
    let (mut s, mut rx) = start(
        ClaudeDriver::new().with_config(AgentConfig::default()),
        config(env),
    );
    s.send("hi".into()).expect("send");
    match next(&mut rx).await {
        AgentEvent::Failed { message } => assert!(message.contains("claude crashed"), "{message}"),
        other => panic!("expected Failed, got {other:?}"),
    }
    s.shutdown();
}

#[tokio::test]
async fn solver_runs_toolless_and_parses_result() {
    let solver = ClaudeSolver::new()
        .with_config(AgentConfig::default())
        .with_program(script());
    let out = solver
        .solve(SolveRequest {
            prompt: "2+2".into(),
            timeout_secs: 15,
        })
        .await
        .expect("solve");
    assert_eq!(out, "solved(2+2) key=absent");
}

#[tokio::test]
async fn solver_missing_program_errors() {
    let solver = ClaudeSolver::new()
        .with_config(AgentConfig::default())
        .with_program("no-such-claude-binary");
    let err = solver
        .solve(SolveRequest {
            prompt: "x".into(),
            timeout_secs: 5,
        })
        .await
        .expect_err("error");
    assert!(err.to_string().contains("no-such-claude-binary"), "{err}");
}

#[test]
fn solver_output_parsing() {
    assert_eq!(
        claude::parse_solver_output(r#"{"type":"result","result":"ok","is_error":false}"#)
            .ok()
            .as_deref(),
        Some("ok")
    );
    assert_eq!(
        claude::parse_solver_output(r#"[{"type":"system"},{"type":"result","result":"last"}]"#)
            .ok()
            .as_deref(),
        Some("last")
    );
    assert!(
        claude::parse_solver_output(r#"{"type":"result","result":"bad","is_error":true}"#).is_err()
    );
    assert!(claude::parse_solver_output("nope").is_err());
}

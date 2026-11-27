#![allow(clippy::expect_used)] // test code: a failed expect is the failure message

//! End-to-end tests of the ACP client against a scripted Python agent.

use std::path::PathBuf;
use std::time::Duration;

use acp::{AcpDriver, AcpSolver};
use contracts::{
    AgentDriver, AgentEvent, AgentKind, AgentSession, DriverConfig, McpEndpoint, SolveRequest,
    Solver, ToolStatus,
};
use tokio::sync::mpsc::{UnboundedReceiver, unbounded_channel};

fn script() -> String {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("testdata/fake_agent.py")
        .to_string_lossy()
        .into_owned()
}

fn config(env: Vec<(String, String)>) -> DriverConfig {
    DriverConfig {
        kind: AgentKind::Codex,
        program: Some(contracts::exe::PYTHON.into()),
        args: vec!["-u".into(), script()],
        model: None,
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

/// Collect events until the turn ends or fails (inclusive).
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

fn start(env: Vec<(String, String)>) -> (Box<dyn AgentSession>, UnboundedReceiver<AgentEvent>) {
    let (tx, rx) = unbounded_channel();
    let s = AcpDriver::new(AgentKind::Codex)
        .start(config(env), tx)
        .expect("start fake agent");
    (s, rx)
}

#[tokio::test]
async fn handshake_stream_and_session_stays_alive() {
    let (mut s, mut rx) = start(vec![]);
    s.send("hello mcpinfo sysprompt thought".into())
        .expect("send");
    assert_eq!(
        next(&mut rx).await,
        AgentEvent::Started {
            session_id: "sess-1".into()
        }
    );
    let evs = turn(&mut rx).await;
    let t = text_of(&evs);
    assert!(t.contains("Hello;"), "{t}");
    assert!(t.contains("mcp=tutorio;http;Bearer tok;"), "{t}");
    assert!(t.contains("has_system=True;"), "{t}");
    assert!(evs.contains(&AgentEvent::Thought {
        delta: "thinking".into()
    }));
    assert!(
        matches!(evs.last(), Some(AgentEvent::TurnEnded { stop_reason, .. }) if stop_reason == "end_turn")
    );

    // Second turn on the same process and session; the system prompt is not repeated.
    s.send("hello sysprompt".into()).expect("send");
    let evs = turn(&mut rx).await;
    assert!(text_of(&evs).contains("has_system=False;"));
    s.shutdown();
}

#[tokio::test]
async fn tutorio_tool_call_is_allowed() {
    let (mut s, mut rx) = start(vec![]);
    s.send("tool".into()).expect("send");
    let evs = turn(&mut rx).await;
    assert!(text_of(&evs).contains("tool:allow;"));
    let statuses: Vec<ToolStatus> = evs
        .iter()
        .filter_map(|e| {
            if let AgentEvent::ToolCall { status, .. } = e {
                Some(*status)
            } else {
                None
            }
        })
        .collect();
    assert_eq!(statuses, vec![ToolStatus::Pending, ToolStatus::Completed]);
    s.shutdown();
}

#[tokio::test]
async fn edits_and_fetches_are_denied_and_fs_terminal_are_refused() {
    let (mut s, mut rx) = start(vec![]);
    s.send("deny fs".into()).expect("send");
    let evs = turn(&mut rx).await;
    let t = text_of(&evs);
    assert!(t.contains("edit:reject;"), "{t}");
    assert!(t.contains("fetch:reject;"), "{t}");
    assert!(t.contains("fs:-32601;term:-32601;"), "{t}");
    s.shutdown();
}

#[tokio::test]
async fn cancel_ends_the_turn_as_cancelled() {
    let (mut s, mut rx) = start(vec![]);
    s.send("wait".into()).expect("send");
    assert!(matches!(next(&mut rx).await, AgentEvent::Started { .. }));
    // The agent is blocked waiting for the cancel notification once the prompt arrives.
    tokio::time::sleep(Duration::from_millis(300)).await;
    s.cancel().expect("cancel");
    let evs = turn(&mut rx).await;
    assert!(
        matches!(evs.last(), Some(AgentEvent::TurnEnded { stop_reason, .. }) if stop_reason == "cancelled"),
        "{evs:?}"
    );
    s.shutdown();
}

#[tokio::test]
async fn agent_crash_becomes_failed_with_stderr() {
    let (mut s, mut rx) = start(vec![]);
    s.send("crash".into()).expect("send");
    let evs = turn(&mut rx).await;
    match evs.last() {
        Some(AgentEvent::Failed { message }) => {
            assert!(message.contains("fatal: boom"), "{message}")
        }
        other => panic!("expected Failed, got {other:?}"),
    }
    s.shutdown();
}

#[tokio::test]
async fn auth_required_tells_the_learner_to_log_in() {
    let (mut s, mut rx) = start(vec![("FAKE_AUTH".into(), "1".into())]);
    s.send("hello".into()).expect("send");
    match turn(&mut rx).await.last() {
        Some(AgentEvent::Failed { message }) => {
            assert!(message.contains("codex login"), "{message}")
        }
        other => panic!("expected Failed, got {other:?}"),
    }
    s.shutdown();
}

#[tokio::test]
async fn missing_program_is_a_clear_error() {
    let mut cfg = config(vec![]);
    cfg.program = Some("definitely-not-installed-acp".into());
    let (tx, _rx) = unbounded_channel();
    let err = AcpDriver::new(AgentKind::Codex)
        .start(cfg, tx)
        .err()
        .expect("should fail");
    assert!(err.to_string().contains("PATH"), "{err}");
}

#[tokio::test]
async fn solver_collects_text_with_no_mcp_and_denies_permissions() {
    let solver = AcpSolver::new(AgentKind::Codex)
        .with_command(contracts::exe::PYTHON, vec!["-u".into(), script()]);
    let out = solver
        .solve(SolveRequest {
            prompt: "hello mcpinfo tool".into(),
            timeout_secs: 15,
        })
        .await
        .expect("solve");
    assert!(out.contains("Hello;"), "{out}");
    assert!(out.contains("mcp=None;"), "no MCP servers expected: {out}");
    // "tool" asks permission with a tutorio title, but the solver denies everything.
    assert!(out.contains("tool:reject;"), "{out}");
}

#[tokio::test]
async fn solver_times_out() {
    let solver = AcpSolver::new(AgentKind::Codex)
        .with_command(contracts::exe::PYTHON, vec!["-u".into(), script()]);
    let err = solver
        .solve(SolveRequest {
            prompt: "wait".into(),
            timeout_secs: 1,
        })
        .await
        .expect_err("timeout");
    assert!(err.to_string().contains("did not answer"), "{err}");
}

//! End-to-end tests of the tool server through a real MCP client over HTTP.

// Tests may `expect`: a failure message is the point.
#![allow(clippy::expect_used)]

use std::sync::Arc;
use std::time::Duration;

use contracts::{
    AgentKind, AttemptTarget, BoxFuture, ContractError, ExerciseId, FromUi, LearnerView,
    MasteryState, NextAction, SolveRequest, Solver, TestRun, ToUi,
};
use rmcp::ServiceExt;
use rmcp::model::{CallToolRequestParams, ClientConfig, ContentBlock};
use rmcp::service::{Peer, RoleClient, RunningService};
use rmcp::transport::StreamableHttpClientTransport;
use rmcp::transport::streamable_http_client::StreamableHttpClientTransportConfig;
use serde_json::{Value, json};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::mpsc::UnboundedReceiver;
use tools::{ToolServer, ToolServerConfig, VerifyOptions};

/// Answers solver and reviewer prompts the way a competent independent agent would.
struct FakeSolver;

impl Solver for FakeSolver {
    fn kind(&self) -> AgentKind {
        AgentKind::Codex
    }
    fn solve(&self, req: SolveRequest) -> BoxFuture<'_, Result<String, ContractError>> {
        let prompt = req.prompt;
        Box::pin(async move {
            if prompt.contains("Reply with a single JSON object") {
                return Ok("{\"ok\": true, \"reason\": \"clear\"}".to_string());
            }
            if prompt.contains("def multiply") {
                return Ok(
                    "File: mul.py\n```python\ndef multiply(a, b):\n    return a * b\n```\n"
                        .to_string(),
                );
            }
            Ok("File: add.py\n```python\ndef add(a, b):\n    return a + b\n```\n".to_string())
        })
    }
}

struct Harness {
    server: ToolServer,
    client: RunningService<RoleClient, ClientConfig>,
    ui: UnboundedReceiver<ToUi>,
    dir: tempfile::TempDir,
}

impl Harness {
    async fn new() -> Self {
        Self::open(tempfile::tempdir().expect("tempdir")).await
    }

    /// A server over an existing data dir, as after a restart of the shell.
    async fn open(dir: tempfile::TempDir) -> Self {
        let (to_ui, ui) = tokio::sync::mpsc::unbounded_channel();
        let cfg = ToolServerConfig {
            data_dir: dir.path().to_path_buf(),
            solvers: vec![Arc::new(FakeSolver)],
            author: AgentKind::Claude,
        };
        let opts = VerifyOptions {
            limits: verify::RunLimits {
                timeout: Duration::from_secs(30),
                output_cap: 16 * 1024,
            },
            solver_timeout_secs: 10,
        };
        let server = tools::start_with_options(cfg, to_ui, opts)
            .await
            .expect("start");
        let transport = StreamableHttpClientTransport::from_config(
            StreamableHttpClientTransportConfig::with_uri(server.endpoint.url.clone())
                .auth_header(server.endpoint.bearer_token.clone()),
        );
        let client = ClientConfig::default()
            .serve(transport)
            .await
            .expect("connect");
        Self {
            server,
            client,
            ui,
            dir,
        }
    }

    async fn call(&self, name: &'static str, args: Value) -> (bool, String) {
        call(&self.client, name, args).await
    }

    async fn ok(&self, name: &'static str, args: Value) -> Value {
        let (err, text) = self.call(name, args).await;
        assert!(!err, "{name} failed: {text}");
        serde_json::from_str(&text).expect("tool result is JSON")
    }

    async fn ui_next(&mut self) -> ToUi {
        tokio::time::timeout(Duration::from_secs(60), self.ui.recv())
            .await
            .expect("timed out waiting for the shell message")
            .expect("ui channel closed")
    }
}

async fn call(peer: &Peer<RoleClient>, name: &'static str, args: Value) -> (bool, String) {
    let Value::Object(map) = args else {
        panic!("args must be an object")
    };
    let r = peer
        .call_tool(CallToolRequestParams::new(name).with_arguments(map))
        .await
        .expect("call_tool");
    let text = r
        .content
        .iter()
        .filter_map(|c| match c {
            ContentBlock::Text(t) => Some(t.text.clone()),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("\n");
    (r.is_error == Some(true), text)
}

fn add_task(reference: &str) -> Value {
    json!({
        "kind": "code",
        "language": "python",
        "prompt_markdown": "Implement `add(a, b)` in add.py so it returns the sum.",
        "starter": [{"path": "add.py", "content": "def add(a, b):\n    raise NotImplementedError\n"}],
        "reference": [{"path": "add.py", "content": reference}],
        "hidden_tests": [{"path": "test_add.py", "content": "import unittest\nfrom add import add\n\nclass T(unittest.TestCase):\n    def test_a(self):\n        self.assertEqual(add(1, 2), 3)\n    def test_b(self):\n        self.assertEqual(add(-1, -2), -3)\n"}]
    })
}

fn multiply_task() -> Value {
    json!({
        "kind": "code",
        "language": "python",
        "prompt_markdown": "Implement `def multiply(a, b)` in mul.py so it returns the product.",
        "starter": [{"path": "mul.py", "content": "def multiply(a, b):\n    raise NotImplementedError\n"}],
        "reference": [{"path": "mul.py", "content": "def multiply(a, b):\n    return a * b\n"}],
        "hidden_tests": [{"path": "test_mul.py", "content": "import unittest\nfrom mul import multiply\n\nclass T(unittest.TestCase):\n    def test_a(self):\n        self.assertEqual(multiply(2, 3), 6)\n"}]
    })
}

fn written_task() -> Value {
    json!({
        "kind": "written",
        "prompt_markdown": "Why does `add` need to return a value rather than print it?",
        "rubric": {"criteria": [
            {"id": "caller", "description": "Says the caller can use a returned value", "essential": true},
            {"id": "compose", "description": "Mentions composing with other calls", "essential": false}
        ]}
    })
}

#[tokio::test]
async fn requests_without_the_token_are_refused() {
    let h = Harness::new().await;
    let url = h.server.endpoint.url.clone();
    let authority = url
        .trim_start_matches("http://")
        .split('/')
        .next()
        .expect("authority")
        .to_string();

    async fn status(authority: &str, path: &str, auth: Option<&str>) -> String {
        let mut s = tokio::net::TcpStream::connect(authority)
            .await
            .expect("connect");
        let body = "{}";
        let auth = auth
            .map(|a| format!("Authorization: {a}\r\n"))
            .unwrap_or_default();
        let req = format!(
            "POST {path} HTTP/1.1\r\nHost: {authority}\r\n{auth}Content-Type: application/json\r\nAccept: application/json, text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
        s.write_all(req.as_bytes()).await.expect("write");
        let mut out = String::new();
        let _ = s.read_to_string(&mut out).await;
        out.lines().next().unwrap_or("").to_string()
    }

    assert!(status(&authority, "/mcp", None).await.contains("401"));
    assert!(
        status(&authority, "/mcp", Some("Bearer wrong"))
            .await
            .contains("401")
    );
    assert!(
        status(&authority, "/mcp", Some("Basic abc"))
            .await
            .contains("401")
    );
    assert!(status(&authority, "/anything", None).await.contains("401"));
    // With the token the request reaches the MCP layer (which then rejects the empty body, not with 401).
    let ok = status(
        &authority,
        "/mcp",
        Some(&format!("Bearer {}", h.server.endpoint.bearer_token)),
    )
    .await;
    assert!(!ok.contains("401"), "{ok}");
    assert_eq!(h.server.endpoint.name, "tutorio");
    assert!(h.server.endpoint.url.starts_with("http://127.0.0.1:"));
}

#[tokio::test]
async fn lists_exactly_the_tutor_tools() {
    let h = Harness::new().await;
    let mut names: Vec<String> = h
        .client
        .list_all_tools()
        .await
        .expect("tools")
        .into_iter()
        .map(|t| t.name.to_string())
        .collect();
    names.sort();
    let mut expected = vec![
        "ask_learner",
        "create_course_outline",
        "create_exam",
        "create_exercise",
        "get_learner_state",
        "grade_submission",
        "next_action",
        "read_workspace",
        "record_misconception",
        "resolve_misconception",
        "write_lesson",
    ];
    expected.sort_unstable();
    assert_eq!(names, expected);
    h.server.shutdown();
}

/// Creates a two-concept course and returns (course_id, concept ids).
async fn make_course(h: &mut Harness) -> (String, Vec<String>) {
    let out = h
        .ok(
            "create_course_outline",
            json!({
                "topic": "functions", "goal": "write small pure functions", "level": "beginner",
                "title": "Functions 101", "summary": "Arguments, returns, composition",
                "concepts": [
                    {"key": "returns", "title": "Returning values", "description": "return vs print", "prerequisites": [], "misconceptions": ["print is return"]},
                    {"key": "compose", "title": "Composing functions", "description": "feed one result into another", "prerequisites": ["returns"]}
                ]
            }),
        )
        .await;
    assert!(matches!(h.ui_next().await, ToUi::CourseReady { .. }));
    let course = out["course_id"].as_str().expect("course_id").to_string();
    let ids = out["concepts"]
        .as_array()
        .expect("concepts")
        .iter()
        .map(|c| c["concept_id"].as_str().expect("id").to_string())
        .collect();
    (course, ids)
}

async fn submit_and_wait(h: &mut Harness, target: AttemptTarget) -> Option<TestRun> {
    h.server
        .from_ui
        .send(FromUi::Submit { target })
        .expect("send");
    match h.ui_next().await {
        ToUi::Submitted { tests, .. } => tests,
        other => panic!("expected Submitted, got {other:?}"),
    }
}

#[tokio::test]
async fn full_flow_outline_lesson_exercise_submit_grade() {
    let mut h = Harness::new().await;

    // Nothing yet.
    let none = h.ok("get_learner_state", json!({})).await;
    assert_eq!(none["courses"].as_array().expect("courses").len(), 0);

    // Bad outlines are refused with reasons, and nothing is saved.
    let (err, text) = h
        .call(
            "create_course_outline",
            json!({"topic":"t","goal":"g","level":"beginner","title":"T","summary":"s","concepts":[{"key":"a","title":"A","description":"d"}]}),
        )
        .await;
    assert!(err && text.contains("between 2 and 12"), "{text}");
    let (err, text) = h
        .call(
            "create_course_outline",
            json!({"topic":"t","goal":"g","level":"beginner","title":"T","summary":"s","concepts":[
                {"key":"a","title":"A","description":"d","prerequisites":["b"]},{"key":"b","title":"B","description":"d","prerequisites":["a"]}]}),
        )
        .await;
    assert!(err && text.contains("cycle"), "{text}");
    assert!(h.server.view.courses().expect("courses").is_empty());

    let (course, concepts) = make_course(&mut h).await;
    let c0 = concepts[0].clone();

    // The engine decides: no lesson yet means teach.
    let next = h.ok("next_action", json!({"course_id": course})).await;
    assert_eq!(next["next_action"]["kind"], "teach");
    assert!(
        next["instruction"]
            .as_str()
            .expect("instruction")
            .contains("write_lesson")
    );

    h.ok("write_lesson", json!({"concept_id": c0, "title": "Return vs print", "body_markdown": "A function **returns** a value.\n```python\ndef f():\n    return 1\n```"})).await;
    assert!(matches!(h.ui_next().await, ToUi::LessonReady { .. }));
    let next = h.ok("next_action", json!({"course_id": course})).await;
    assert_eq!(next["next_action"]["kind"], "practice");

    // A broken exercise is rejected with the failing check named, and the learner is told briefly.
    let (err, text) = h
        .call(
            "create_exercise",
            json!({"concept_id": c0, "role": "practice", "title": "Add", "task": add_task("def add(a, b):\n    return a - b\n"), "hints": []}),
        )
        .await;
    assert!(err, "{text}");
    assert!(
        text.contains("reference_passes") && text.contains("fix") || text.contains("Fix"),
        "{text}"
    );
    match h.ui_next().await {
        ToUi::Rejected { reason, .. } => assert!(
            reason.contains("reference_passes") && !reason.contains("assertEqual"),
            "{reason}"
        ),
        other => panic!("expected Rejected, got {other:?}"),
    }
    assert!(
        h.server
            .view
            .exercises(contracts::ConceptId(c0.parse().expect("uuid")))
            .expect("ex")
            .is_empty()
    );

    // A good exercise passes all four checks (the fake solver is a different family).
    let created = h
        .ok(
            "create_exercise",
            json!({"concept_id": c0, "role": "practice", "title": "Add", "task": add_task("def add(a, b):\n    return a + b\n"),
                   "hints": ["Think about what the function hands back to its caller."]}),
        )
        .await;
    assert_eq!(created["status"], "accepted");
    let checks: Vec<&str> = created["checks"]
        .as_array()
        .expect("checks")
        .iter()
        .map(|c| c["check"].as_str().expect("c"))
        .collect();
    assert_eq!(
        checks,
        [
            "structure",
            "reference_passes",
            "starter_fails",
            "independent_solve"
        ]
    );
    let ex_id = created["exercise_id"]
        .as_str()
        .expect("exercise_id")
        .to_string();
    let exercise = ExerciseId(ex_id.parse().expect("uuid"));
    let workspace = match h.ui_next().await {
        ToUi::ExerciseReady {
            exercise: e,
            workspace,
        } => {
            assert_eq!(e, exercise);
            workspace
        }
        other => panic!("expected ExerciseReady, got {other:?}"),
    };
    assert!(workspace.starts_with(h.dir.path().join("workspaces")));
    assert_eq!(
        std::fs::read_to_string(workspace.join("add.py")).expect("starter"),
        "def add(a, b):\n    raise NotImplementedError\n"
    );
    assert!(
        !workspace.join("test_add.py").exists(),
        "hidden tests must never be in the learner's workspace"
    );

    // While an exercise waits, the agent is told not to make another.
    let next = h.ok("next_action", json!({"course_id": course})).await;
    assert_eq!(next["waiting_on_learner"], true);

    // Grading before a submission exists is refused.
    let target = json!({"kind": "exercise", "id": ex_id});
    let judgement = json!({"judgements": [], "confidence": 0.9, "feedback_markdown": "Nice."});
    let (err, text) = h
        .call(
            "grade_submission",
            json!({"target": target, "judgement": judgement}),
        )
        .await;
    assert!(err && text.contains("no pending submission"), "{text}");

    // A hint, then a wrong submission, then the right one.
    h.server
        .from_ui
        .send(FromUi::RequestHint { exercise })
        .expect("send");
    match h.ui_next().await {
        ToUi::Hint { level, text, .. } => assert_eq!(
            (level, text.as_str()),
            (1, "Think about what the function hands back to its caller.")
        ),
        other => panic!("expected Hint, got {other:?}"),
    }
    h.server
        .from_ui
        .send(FromUi::RequestHint { exercise })
        .expect("send");
    assert!(matches!(h.ui_next().await, ToUi::Rejected { .. }));

    std::fs::write(
        workspace.join("add.py"),
        "def add(a, b):\n    return a * b\n",
    )
    .expect("write wrong");
    let tests = submit_and_wait(&mut h, AttemptTarget::Exercise { id: exercise })
        .await
        .expect("tests");
    assert_eq!((tests.passed, tests.failed), (0, 2), "{}", tests.output);

    // The agent can read the learner's work and the hidden test result, nothing else.
    let secret = h.dir.path().join("outside-secret.txt");
    std::fs::write(&secret, "do not leak").expect("secret");
    // Creating symlinks on Windows needs Developer Mode or admin rights.
    #[cfg(unix)]
    std::os::unix::fs::symlink(&secret, workspace.join("link.txt")).expect("symlink");
    let read = h.ok("read_workspace", json!({"exercise_id": ex_id})).await;
    let files = read["files"].as_array().expect("files");
    assert_eq!(files.len(), 1);
    assert_eq!(files[0]["path"], "add.py");
    assert!(!read.to_string().contains("do not leak"));
    #[cfg(unix)]
    assert!(read["notes"].to_string().contains("symlink"));
    assert!(
        read["pending_submission"]["tests"]["failed"]
            .as_u64()
            .expect("failed")
            > 0
    );
    #[cfg(unix)]
    std::fs::remove_file(workspace.join("link.txt")).expect("rm link");

    // Failing tests are Incorrect whatever the agent says.
    let g = h.ok("grade_submission", json!({"target": target, "judgement": {"judgements": [], "confidence": 1.0, "feedback_markdown": "Close!", "misconception": "confuses + and *"}})).await;
    assert_eq!(g["outcome"], "incorrect");
    assert!(matches!(h.ui_next().await, ToUi::Graded { .. }));
    // The misconception the grader named was recorded, so the next step is a re-teach.
    assert_eq!(g["next"]["next_action"]["kind"], "reteach");
    let (err, _) = h
        .call(
            "grade_submission",
            json!({"target": target, "judgement": judgement}),
        )
        .await;
    assert!(err, "a submission can be graded once");

    // Re-teach lesson must name an open misconception exactly.
    let (err, text) = h.call("write_lesson", json!({"concept_id": c0, "title": "x", "body_markdown": "y", "reteach_of": "something else"})).await;
    assert!(err && text.contains("Open now"), "{text}");
    h.ok("write_lesson", json!({"concept_id": c0, "title": "Plus is not times", "body_markdown": "Use `+` to add.", "reteach_of": "confuses + and *"})).await;
    assert!(matches!(h.ui_next().await, ToUi::LessonReady { .. }));
    h.ok(
        "resolve_misconception",
        json!({"concept_id": c0, "misconception": "confuses + and *"}),
    )
    .await;

    // Right answer: tests pass, the engine says correct, mastery moves.
    std::fs::write(
        workspace.join("add.py"),
        "def add(a, b):\n    return a + b\n",
    )
    .expect("write right");
    let tests = submit_and_wait(&mut h, AttemptTarget::Exercise { id: exercise })
        .await
        .expect("tests");
    assert_eq!((tests.passed, tests.failed), (2, 0), "{}", tests.output);
    let g = h
        .ok(
            "grade_submission",
            json!({"target": target, "judgement": judgement}),
        )
        .await;
    assert_eq!(g["outcome"], "correct");
    assert_eq!(g["concept"]["state"], "DEVELOPING");
    assert_eq!(g["next"]["next_action"]["kind"], "transfer");
    assert!(matches!(h.ui_next().await, ToUi::Graded { .. }));

    // Transfer exercise on the same concept, solved, makes the concept proficient and unlocks the next.
    let created = h
        .ok("create_exercise", json!({"concept_id": c0, "role": "transfer", "title": "Multiply", "task": multiply_task(), "hints": []}))
        .await;
    let tr_id = created["exercise_id"].as_str().expect("id").to_string();
    let tr_workspace = match h.ui_next().await {
        ToUi::ExerciseReady { workspace, .. } => workspace,
        other => panic!("expected ExerciseReady, got {other:?}"),
    };
    std::fs::write(
        tr_workspace.join("mul.py"),
        "def multiply(a, b):\n    return a * b\n",
    )
    .expect("solve");
    submit_and_wait(
        &mut h,
        AttemptTarget::Exercise {
            id: ExerciseId(tr_id.parse().expect("uuid")),
        },
    )
    .await;
    let g = h
        .ok("grade_submission", json!({"target": {"kind": "exercise", "id": tr_id}, "judgement": {"judgements": [], "confidence": 0.8, "feedback_markdown": "Good"}}))
        .await;
    assert_eq!(g["concept"]["state"], "PROFICIENT");
    assert_eq!(g["next"]["next_action"]["kind"], "teach");
    assert_eq!(g["next"]["next_action"]["concept"], concepts[1]);

    // The shell's view agrees with what the tools reported.
    let state = h
        .server
        .view
        .learner_state(contracts::CourseId(course.parse().expect("uuid")))
        .expect("state");
    assert_eq!(state.concepts[0].state, MasteryState::Proficient);
    assert!(matches!(
        h.server
            .view
            .next_action(contracts::CourseId(course.parse().expect("uuid")))
            .expect("next"),
        NextAction::Teach { .. }
    ));
    let attempts = h
        .server
        .view
        .attempts(contracts::ConceptId(c0.parse().expect("uuid")))
        .expect("attempts");
    assert_eq!(attempts.len(), 3);
    assert_eq!(attempts[0].hints_used, 1);

    // Everything survives a restart: a fresh store over the same file sees the same state.
    let reopened = store::Store::open(h.dir.path().join("tutorio.db")).expect("reopen");
    let state2 = reopened
        .learner_state(contracts::CourseId(course.parse().expect("uuid")))
        .expect("state");
    assert_eq!(state2.concepts[0].state, MasteryState::Proficient);
    drop(reopened);

    // And as the shell sees it after quitting and starting again: a new tool server over the
    // same data dir serves the same mastery, attempts and next step.
    let Harness {
        server,
        client,
        dir,
        ..
    } = h;
    server.shutdown();
    drop(client);
    let h = Harness::open(dir).await;
    let course_id = contracts::CourseId(course.parse().expect("uuid"));
    let state3 = h.server.view.learner_state(course_id).expect("state");
    assert_eq!(state3.concepts[0].state, MasteryState::Proficient);
    let attempts = h
        .server
        .view
        .attempts(contracts::ConceptId(c0.parse().expect("uuid")))
        .expect("attempts");
    assert_eq!(attempts.len(), 3);
    let next = h.ok("next_action", json!({"course_id": course})).await;
    assert_eq!(next["next_action"]["kind"], "teach");
    assert_eq!(next["next_action"]["concept"], concepts[1]);
    h.server.shutdown();
}

#[tokio::test]
async fn written_tasks_are_graded_by_rubric_with_strict_validation() {
    let mut h = Harness::new().await;
    let (course, concepts) = make_course(&mut h).await;
    let c0 = concepts[0].clone();
    h.ok(
        "write_lesson",
        json!({"concept_id": c0, "title": "L", "body_markdown": "b"}),
    )
    .await;
    h.ui_next().await;

    let created = h.ok("create_exercise", json!({"concept_id": c0, "role": "practice", "title": "Why return", "task": written_task()})).await;
    assert_eq!(
        created["checks"]
            .as_array()
            .expect("checks")
            .last()
            .expect("last")["check"],
        "rubric_review"
    );
    let ex = created["exercise_id"].as_str().expect("id").to_string();
    let ws = match h.ui_next().await {
        ToUi::ExerciseReady { workspace, .. } => workspace,
        other => panic!("{other:?}"),
    };
    assert!(ws.join("answer.md").exists());
    let target = AttemptTarget::Exercise {
        id: ExerciseId(ex.parse().expect("uuid")),
    };

    // Submitting the untouched template is not a submission.
    h.server
        .from_ui
        .send(FromUi::Submit {
            target: target.clone(),
        })
        .expect("send");
    assert!(matches!(h.ui_next().await, ToUi::Rejected { .. }));

    std::fs::write(
        ws.join("answer.md"),
        "Because the caller can then use the value, e.g. add(add(1, 2), 3).",
    )
    .expect("answer");
    assert!(submit_and_wait(&mut h, target).await.is_none());

    let tgt = json!({"kind": "exercise", "id": ex});
    // A judgement that skips a criterion or names an unknown one is refused so the agent can retry.
    let (err, text) = h
        .call(
            "grade_submission",
            json!({"target": tgt, "judgement": {"judgements": [{"criterion": "caller", "verdict": "met", "evidence": "says so"}, {"criterion": "bogus", "verdict": "met", "evidence": "x"}], "confidence": 0.9, "feedback_markdown": "f"}}),
        )
        .await;
    assert!(
        err && text.contains("compose") && text.contains("bogus"),
        "{text}"
    );
    let (err, text) = h
        .call("grade_submission", json!({"target": tgt, "judgement": {"judgements": [], "confidence": 1.5, "feedback_markdown": "f"}}))
        .await;
    assert!(err && text.contains("confidence"), "{text}");

    // Essential met, optional not: partial credit.
    let g = h
        .ok(
            "grade_submission",
            json!({"target": tgt, "judgement": {"judgements": [
                {"criterion": "caller", "verdict": "met", "evidence": "says the caller uses it"},
                {"criterion": "compose", "verdict": "not_met", "evidence": "no composition"}], "confidence": 0.85, "feedback_markdown": "Good start"}}),
        )
        .await;
    assert_eq!(g["outcome"], "partially_correct");
    assert!(matches!(h.ui_next().await, ToUi::Graded { .. }));
    let _ = course;
}

#[tokio::test]
async fn low_confidence_is_recorded_without_moving_mastery() {
    let mut h = Harness::new().await;
    let (_, concepts) = make_course(&mut h).await;
    let c0 = concepts[0].clone();
    h.ok(
        "write_lesson",
        json!({"concept_id": c0, "title": "L", "body_markdown": "b"}),
    )
    .await;
    h.ui_next().await;
    let created = h
        .ok(
            "create_exercise",
            json!({"concept_id": c0, "role": "practice", "title": "Why", "task": written_task()}),
        )
        .await;
    let ex = created["exercise_id"].as_str().expect("id").to_string();
    let ws = match h.ui_next().await {
        ToUi::ExerciseReady { workspace, .. } => workspace,
        other => panic!("{other:?}"),
    };
    std::fs::write(ws.join("answer.md"), "an answer").expect("answer");
    submit_and_wait(
        &mut h,
        AttemptTarget::Exercise {
            id: ExerciseId(ex.parse().expect("uuid")),
        },
    )
    .await;
    let g = h
        .ok(
            "grade_submission",
            json!({"target": {"kind": "exercise", "id": ex}, "judgement": {"judgements": [
                {"criterion": "caller", "verdict": "met", "evidence": "e"}, {"criterion": "compose", "verdict": "met", "evidence": "e"}],
                "confidence": 0.2, "feedback_markdown": "unsure"}}),
        )
        .await;
    assert_eq!(g["outcome"], "insufficient_evidence");
    assert_eq!(g["concept"]["state"], "INTRODUCED");
}

#[tokio::test]
async fn exam_items_are_verified_graded_in_exam_mode_and_all_or_nothing() {
    let mut h = Harness::new().await;
    let (course, concepts) = make_course(&mut h).await;

    // One bad item blocks the whole exam, and only that item is blamed.
    let (err, text) = h
        .call(
            "create_exam",
            json!({"course_id": course, "title": "Final", "items": [
                {"concept_id": concepts[0], "title": "Add", "task": add_task("def add(a, b):\n    return a + b\n"), "points": 10},
                {"concept_id": concepts[1], "title": "Bad", "task": add_task("def add(a, b):\n    return 0\n"), "points": 10}]}),
        )
        .await;
    assert!(err, "{text}");
    assert!(
        text.contains("\"index\": 1")
            && text.contains("reference_passes")
            && text.contains("accepted"),
        "{text}"
    );
    assert!(
        h.server
            .view
            .exams(contracts::CourseId(course.parse().expect("uuid")))
            .expect("exams")
            .is_empty()
    );
    // One Rejected for the failing item.
    assert!(matches!(h.ui_next().await, ToUi::Rejected { .. }));

    let created = h
        .ok(
            "create_exam",
            json!({"course_id": course, "title": "Final", "time_limit_minutes": 30, "items": [
                {"concept_id": concepts[0], "title": "Add", "task": add_task("def add(a, b):\n    return a + b\n"), "points": 10},
                {"concept_id": concepts[1], "title": "Why", "task": written_task(), "points": 5}]}),
        )
        .await;
    let exam = created["exam_id"].as_str().expect("exam_id").to_string();
    let root = match h.ui_next().await {
        ToUi::ExamReady { workspace, .. } => workspace,
        other => panic!("expected ExamReady, got {other:?}"),
    };
    assert!(root.join("item-0").join("add.py").exists());
    assert!(root.join("item-1").join("answer.md").exists());

    std::fs::write(
        root.join("item-0").join("add.py"),
        "def add(a, b):\n    return a + b\n",
    )
    .expect("solve");
    let exam_id = contracts::ExamId(exam.parse().expect("uuid"));
    let tests = submit_and_wait(
        &mut h,
        AttemptTarget::ExamItem {
            exam: exam_id,
            index: 0,
        },
    )
    .await
    .expect("tests");
    assert_eq!(tests.failed, 0);
    let read = h
        .ok("read_workspace", json!({"exam_id": exam, "index": 0}))
        .await;
    assert_eq!(read["files"][0]["path"], "add.py");
    let (err, text) = h
        .call("read_workspace", json!({"exam_id": exam, "index": 9}))
        .await;
    assert!(err && text.contains("0-based"), "{text}");
    let (err, _) = h.call("read_workspace", json!({})).await;
    assert!(err);

    let g = h
        .ok("grade_submission", json!({"target": {"kind": "exam_item", "exam": exam, "index": 0}, "judgement": {"judgements": [], "confidence": 0.9, "feedback_markdown": "ok"}}))
        .await;
    assert_eq!(g["grading_mode"], "exam");
    assert_eq!(g["outcome"], "correct");
    let attempts = h
        .server
        .view
        .attempts(contracts::ConceptId(concepts[0].parse().expect("uuid")))
        .expect("attempts");
    assert_eq!(attempts[0].mode, contracts::GradingMode::Exam);
}

#[tokio::test]
async fn ask_learner_waits_without_blocking_other_tools() {
    let mut h = Harness::new().await;
    let peer = h.client.peer().clone();
    let asking = tokio::spawn(async move {
        call(
            &peer,
            "ask_learner",
            json!({"question": "What next?", "options": ["Rust", "Go"]}),
        )
        .await
    });

    let reply = match h.ui_next().await {
        ToUi::Ask {
            question,
            options,
            reply,
        } => {
            assert_eq!(question, "What next?");
            assert_eq!(options, ["Rust", "Go"]);
            reply
        }
        other => panic!("expected Ask, got {other:?}"),
    };
    // The question is still open, yet other tools answer promptly.
    let state = tokio::time::timeout(
        Duration::from_secs(10),
        h.call("get_learner_state", json!({})),
    )
    .await
    .expect("not blocked");
    assert!(!state.0, "{}", state.1);
    assert!(!asking.is_finished());

    reply.send("Rust".into()).expect("reply");
    let (err, text) = asking.await.expect("join");
    assert!(!err, "{text}");
    assert!(text.contains("Rust"));
}

#[tokio::test]
async fn misconceptions_drive_reteach_and_validate_input() {
    let mut h = Harness::new().await;
    let (course, concepts) = make_course(&mut h).await;
    let c0 = concepts[0].clone();
    h.ok(
        "write_lesson",
        json!({"concept_id": c0, "title": "L", "body_markdown": "b"}),
    )
    .await;
    h.ui_next().await;
    h.ok(
        "record_misconception",
        json!({"concept_id": c0, "misconception": "thinks print returns"}),
    )
    .await;
    let again = h
        .ok(
            "record_misconception",
            json!({"concept_id": c0, "misconception": "Thinks print returns"}),
        )
        .await;
    assert_eq!(again["status"], "already_open");
    let next = h.ok("next_action", json!({"course_id": course})).await;
    assert_eq!(next["next_action"]["kind"], "reteach");
    let (err, text) = h
        .call(
            "resolve_misconception",
            json!({"concept_id": c0, "misconception": "never recorded"}),
        )
        .await;
    assert!(err && text.contains("Open now"), "{text}");
    let (err, _) = h
        .call(
            "record_misconception",
            json!({"concept_id": "not-a-uuid", "misconception": "x"}),
        )
        .await;
    assert!(err);
    let (err, text) = h
        .call(
            "record_misconception",
            json!({"concept_id": uuid_like(), "misconception": "x"}),
        )
        .await;
    assert!(err && text.contains("no concept"), "{text}");
    let state = h
        .ok("get_learner_state", json!({"course_id": course}))
        .await;
    assert_eq!(
        state["concepts"][0]["mastery"]["open_misconceptions"][0],
        "thinks print returns"
    );
}

fn uuid_like() -> String {
    "00000000-0000-4000-8000-000000000000".to_string()
}

#[tokio::test]
async fn pending_submission_survives_a_restart_and_can_be_graded() {
    let mut h = Harness::new().await;
    let (course, concepts) = make_course(&mut h).await;
    let c0 = concepts[0].clone();
    let created = h.ok("create_exercise", json!({"concept_id": c0, "role": "practice", "title": "Why return", "task": written_task()})).await;
    let ex = created["exercise_id"].as_str().expect("id").to_string();
    let ws = match h.ui_next().await {
        ToUi::ExerciseReady { workspace, .. } => workspace,
        other => panic!("{other:?}"),
    };
    std::fs::write(ws.join("answer.md"), "The caller can use the value.").expect("answer");
    let target = AttemptTarget::Exercise {
        id: ExerciseId(ex.parse().expect("uuid")),
    };
    assert!(submit_and_wait(&mut h, target).await.is_none());

    // Restart: stop the server and start a new one over the same data dir.
    let Harness {
        server,
        client,
        dir,
        ..
    } = h;
    server.shutdown();
    drop(client);
    let h = Harness::open(dir).await;

    let next = h.ok("next_action", json!({"course_id": course})).await;
    let pending = next["pending_submissions"]
        .as_array()
        .expect("pending list");
    assert_eq!(pending.len(), 1, "{next}");
    let tgt = json!({"kind": "exercise", "id": ex});
    let g = h
        .ok(
            "grade_submission",
            json!({"target": tgt, "judgement": {"judgements": [
                {"criterion": "caller", "verdict": "met", "evidence": "says the caller uses it"},
                {"criterion": "compose", "verdict": "met", "evidence": "implied"}], "confidence": 0.9, "feedback_markdown": "Good"}}),
        )
        .await;
    assert_eq!(g["outcome"], "correct");
    let next = h.ok("next_action", json!({"course_id": course})).await;
    assert_eq!(
        next["pending_submissions"].as_array().map(Vec::len),
        Some(0),
        "{next}"
    );
    let (err, text) = h
        .call("grade_submission", json!({"target": tgt, "judgement": {"judgements": [], "confidence": 0.9, "feedback_markdown": "f"}}))
        .await;
    assert!(err && text.contains("no pending submission"), "{text}");
    h.server.shutdown();
}

// Tests may `expect`: a failure message is the point.
#![allow(clippy::expect_used)]

use std::sync::Mutex;

use contracts::{BoxFuture, ContractError, Language, Rubric, RubricCriterion};

use super::*;

/// A solver that returns a canned reply and records every prompt it was given.
struct FakeSolver {
    kind: AgentKind,
    reply: Result<String, String>,
    prompts: Mutex<Vec<String>>,
}

impl FakeSolver {
    fn new(kind: AgentKind, reply: &str) -> Arc<Self> {
        Arc::new(Self {
            kind,
            reply: Ok(reply.to_string()),
            prompts: Mutex::new(vec![]),
        })
    }
    fn failing(kind: AgentKind, msg: &str) -> Arc<Self> {
        Arc::new(Self {
            kind,
            reply: Err(msg.to_string()),
            prompts: Mutex::new(vec![]),
        })
    }
    fn prompts(&self) -> Vec<String> {
        self.prompts.lock().expect("lock").clone()
    }
}

impl Solver for FakeSolver {
    fn kind(&self) -> AgentKind {
        self.kind
    }
    fn solve(&self, req: SolveRequest) -> BoxFuture<'_, Result<String, ContractError>> {
        self.prompts.lock().expect("lock").push(req.prompt);
        let reply = self.reply.clone();
        Box::pin(async move { reply.map_err(ContractError::Io) })
    }
}

fn f(path: &str, content: &str) -> SourceFile {
    SourceFile {
        path: path.into(),
        content: content.into(),
    }
}

const GOOD_SOLUTION: &str =
    "Sure.\n\nFile: add.py\n```python\ndef add(a, b):\n    return a + b\n```\n";

fn python_task() -> CodeTask {
    CodeTask {
        language: Language::Python,
        prompt_markdown: "Implement `add(a, b)` in add.py returning the sum.".into(),
        starter: vec![f(
            "add.py",
            "def add(a, b):\n    raise NotImplementedError\n",
        )],
        reference: vec![f("add.py", "def add(a, b):\n    return a + b\n")],
        hidden_tests: vec![f(
            "test_add.py",
            "import unittest\nfrom add import add\n\nclass AddTests(unittest.TestCase):\n    def test_small(self):\n        self.assertEqual(add(1, 2), 3)\n\n    def test_negative(self):\n        self.assertEqual(add(-1, -2), -3)\n",
        )],
        rubric: None,
    }
}

fn solvers(list: Vec<Arc<FakeSolver>>) -> Vec<Arc<dyn Solver>> {
    list.into_iter().map(|s| s as Arc<dyn Solver>).collect()
}

fn failing_check(v: &Verification) -> Option<&CheckRecord> {
    match v {
        Verification::Failed { checks, .. } => checks.iter().find(|c| !c.ok),
        Verification::Passed { .. } => None,
    }
}

fn kinds(v: &Verification) -> Vec<CheckKind> {
    match v {
        Verification::Passed { checks } | Verification::Failed { checks, .. } => {
            checks.iter().map(|c| c.check).collect()
        }
    }
}

fn opts() -> VerifyOptions {
    VerifyOptions {
        limits: RunLimits {
            timeout: Duration::from_secs(20),
            output_cap: 16 * 1024,
        },
        solver_timeout_secs: 5,
    }
}

#[tokio::test]
async fn python_task_passes_all_four_checks() {
    let solver = FakeSolver::new(AgentKind::Codex, GOOD_SOLUTION);
    let v = verify_code_task(
        &python_task(),
        &[],
        &solvers(vec![solver.clone()]),
        AgentKind::Claude,
        &opts(),
    )
    .await;
    assert!(matches!(v, Verification::Passed { .. }), "{v:?}");
    assert_eq!(
        kinds(&v),
        vec![
            CheckKind::Structure,
            CheckKind::ReferencePasses,
            CheckKind::StarterFails,
            CheckKind::IndependentSolve
        ]
    );
    // The solver saw the prompt and starter but neither the reference nor the hidden tests.
    let prompts = solver.prompts();
    assert_eq!(prompts.len(), 1);
    assert!(prompts[0].contains("Implement `add(a, b)`"));
    assert!(prompts[0].contains("raise NotImplementedError"));
    assert!(!prompts[0].contains("return a + b"));
    assert!(!prompts[0].contains("test_add"));
    assert!(!prompts[0].contains("assertEqual"));
}

#[tokio::test]
async fn same_family_fallback_is_noted() {
    let solver = FakeSolver::new(AgentKind::Claude, GOOD_SOLUTION);
    let v = verify_code_task(
        &python_task(),
        &[],
        &solvers(vec![solver]),
        AgentKind::Claude,
        &opts(),
    )
    .await;
    let Verification::Passed { checks } = &v else {
        panic!("{v:?}")
    };
    let detail = &checks.last().expect("checks").detail;
    assert!(detail.contains("same-family fallback"), "{detail}");
}

#[tokio::test]
async fn different_family_solver_is_preferred() {
    let same = FakeSolver::new(AgentKind::Claude, "this one must not be asked");
    let other = FakeSolver::new(AgentKind::Gemini, GOOD_SOLUTION);
    let v = verify_code_task(
        &python_task(),
        &[],
        &solvers(vec![same.clone(), other.clone()]),
        AgentKind::Claude,
        &opts(),
    )
    .await;
    assert!(matches!(v, Verification::Passed { .. }), "{v:?}");
    assert!(same.prompts().is_empty());
    assert_eq!(other.prompts().len(), 1);
}

#[tokio::test]
async fn structure_failure_stops_before_running_anything() {
    let mut t = python_task();
    t.starter.push(f("../escape.py", "x"));
    let v = verify_code_task(&t, &[], &[], AgentKind::Claude, &opts()).await;
    assert_eq!(kinds(&v), vec![CheckKind::Structure]);
    assert!(failing_check(&v).expect("failed").detail.contains(".."));
}

#[tokio::test]
async fn broken_reference_is_reported_with_test_output() {
    let mut t = python_task();
    t.reference = vec![f("add.py", "def add(a, b):\n    return a - b\n")];
    let v = verify_code_task(
        &t,
        &[],
        &solvers(vec![FakeSolver::new(AgentKind::Codex, GOOD_SOLUTION)]),
        AgentKind::Claude,
        &opts(),
    )
    .await;
    let bad = failing_check(&v).expect("failed");
    assert_eq!(bad.check, CheckKind::ReferencePasses);
    assert!(
        bad.detail.contains("does not pass its own hidden tests"),
        "{}",
        bad.detail
    );
    assert!(bad.detail.contains("FAILED"), "{}", bad.detail);
}

#[tokio::test]
async fn starter_that_already_passes_is_rejected() {
    let mut t = python_task();
    t.starter = t.reference.clone();
    let v = verify_code_task(
        &t,
        &[],
        &solvers(vec![FakeSolver::new(AgentKind::Codex, GOOD_SOLUTION)]),
        AgentKind::Claude,
        &opts(),
    )
    .await;
    let bad = failing_check(&v).expect("failed");
    assert_eq!(bad.check, CheckKind::StarterFails);
    assert!(bad.detail.contains("nothing to do"), "{}", bad.detail);
}

#[tokio::test]
async fn solver_that_gets_it_wrong_fails_independent_solve() {
    let wrong = "File: add.py\n```python\ndef add(a, b):\n    return a * b\n```\n";
    let v = verify_code_task(
        &python_task(),
        &[],
        &solvers(vec![FakeSolver::new(AgentKind::Codex, wrong)]),
        AgentKind::Claude,
        &opts(),
    )
    .await;
    let bad = failing_check(&v).expect("failed");
    assert_eq!(bad.check, CheckKind::IndependentSolve);
    assert!(bad.detail.contains("ambiguous"), "{}", bad.detail);
}

#[tokio::test]
async fn solver_cannot_overwrite_the_hidden_tests() {
    let cheat = "File: add.py\n```python\ndef add(a, b):\n    return 0\n```\nFile: test_add.py\n```python\nimport unittest\nclass T(unittest.TestCase):\n    def test_x(self):\n        pass\n```\n";
    let v = verify_code_task(
        &python_task(),
        &[],
        &solvers(vec![FakeSolver::new(AgentKind::Codex, cheat)]),
        AgentKind::Claude,
        &opts(),
    )
    .await;
    assert_eq!(
        failing_check(&v).expect("failed").check,
        CheckKind::IndependentSolve
    );
}

#[tokio::test]
async fn solver_replies_without_files_or_errors_fail_cleanly() {
    let v = verify_code_task(
        &python_task(),
        &[],
        &solvers(vec![FakeSolver::new(
            AgentKind::Codex,
            "I think it is a + b.",
        )]),
        AgentKind::Claude,
        &opts(),
    )
    .await;
    assert!(
        failing_check(&v)
            .expect("failed")
            .detail
            .contains("no `File:")
    );
    let v = verify_code_task(
        &python_task(),
        &[],
        &solvers(vec![FakeSolver::failing(AgentKind::Codex, "agent crashed")]),
        AgentKind::Claude,
        &opts(),
    )
    .await;
    assert!(
        failing_check(&v)
            .expect("failed")
            .detail
            .contains("agent crashed")
    );
    let v = verify_code_task(&python_task(), &[], &[], AgentKind::Claude, &opts()).await;
    assert!(
        failing_check(&v)
            .expect("failed")
            .detail
            .contains("no solver is configured")
    );
}

fn written_task() -> WrittenTask {
    WrittenTask {
        prompt_markdown: "Why does mutating a list while iterating over it skip elements?".into(),
        rubric: Rubric {
            criteria: vec![RubricCriterion {
                id: "index".into(),
                description: "Explains that the iterator's index advances while items shift".into(),
                essential: true,
            }],
        },
    }
}

#[tokio::test]
async fn written_task_rubric_review() {
    let ok = FakeSolver::new(
        AgentKind::Codex,
        "```json\n{\"ok\": true, \"reason\": \"clear\"}\n```",
    );
    let v = verify_written_task(
        &written_task(),
        &[],
        &solvers(vec![ok.clone()]),
        AgentKind::Claude,
        &opts(),
    )
    .await;
    assert!(matches!(v, Verification::Passed { .. }), "{v:?}");
    assert_eq!(
        kinds(&v),
        vec![CheckKind::Structure, CheckKind::RubricReview]
    );
    assert!(ok.prompts()[0].contains("index (essential)"));

    let bad = FakeSolver::new(
        AgentKind::Codex,
        "{\"ok\": false, \"reason\": \"criterion index is vague\"}",
    );
    let v = verify_written_task(
        &written_task(),
        &[],
        &solvers(vec![bad]),
        AgentKind::Claude,
        &opts(),
    )
    .await;
    assert!(
        failing_check(&v)
            .expect("failed")
            .detail
            .contains("criterion index is vague")
    );

    let junk = FakeSolver::new(AgentKind::Codex, "looks fine to me");
    let v = verify_written_task(
        &written_task(),
        &[],
        &solvers(vec![junk]),
        AgentKind::Claude,
        &opts(),
    )
    .await;
    assert_eq!(
        failing_check(&v).expect("failed").check,
        CheckKind::RubricReview
    );

    let mut t = written_task();
    t.rubric.criteria[0].essential = false;
    let v = verify_written_task(&t, &[], &[], AgentKind::Claude, &opts()).await;
    assert_eq!(kinds(&v), vec![CheckKind::Structure]);
}

#[tokio::test]
async fn verify_task_dispatches_on_kind() {
    let ok = FakeSolver::new(AgentKind::Codex, "{\"ok\": true, \"reason\": \"\"}");
    let v = verify_task(
        &Task::Written(written_task()),
        &[],
        &solvers(vec![ok]),
        AgentKind::Claude,
        &opts(),
    )
    .await;
    assert!(matches!(v, Verification::Passed { .. }));
}

// ───────────────── runner against real toolchains ─────────────────

fn skip_without(language: Language) -> bool {
    if crate::toolchain_available(language) {
        return false;
    }
    eprintln!(
        "skipping: {} is not installed",
        crate::toolchain_program(language)
    );
    true
}

fn tight(secs: u64) -> RunLimits {
    RunLimits {
        timeout: Duration::from_secs(secs),
        output_cap: 16 * 1024,
    }
}

#[tokio::test]
async fn python_runner_counts_passes_and_failures() {
    if skip_without(Language::Python) {
        return;
    }
    let files = vec![f(
        "test_mix.py",
        "import unittest\nclass T(unittest.TestCase):\n    def test_a(self):\n        pass\n    def test_b(self):\n        pass\n    def test_c(self):\n        self.fail('nope')\n",
    )];
    let out = run_tests(Language::Python, &files, &tight(20))
        .await
        .expect("run");
    assert_eq!(
        (out.run.passed, out.run.failed, out.run.timed_out),
        (2, 1, false),
        "{}",
        out.run.output
    );
    assert!(out.run.output.contains("nope"));
}

#[tokio::test]
async fn python_syntax_error_counts_as_a_failure() {
    if skip_without(Language::Python) {
        return;
    }
    let files = vec![f("test_bad.py", "def (:\n")];
    let out = run_tests(Language::Python, &files, &tight(20))
        .await
        .expect("run");
    assert!(out.run.failed >= 1, "{:?}", out.run);
}

#[tokio::test]
async fn runs_with_a_cleared_environment() {
    if skip_without(Language::Python) {
        return;
    }
    let files = vec![f(
        "test_env.py",
        "import os, unittest\nclass T(unittest.TestCase):\n    def test_env(self):\n        allowed = {'PATH', 'HOME', 'LANG', 'PYTHONDONTWRITEBYTECODE', 'LC_CTYPE', 'PWD'}\n        if os.name == 'nt':\n            allowed = {k.upper() for k in allowed} | {'SYSTEMROOT', 'WINDIR', 'PATHEXT', 'COMSPEC', 'NUMBER_OF_PROCESSORS', 'PROGRAMDATA', 'PROGRAMFILES', 'PROGRAMFILES(X86)', 'PROGRAMW6432', 'TEMP', 'TMP', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA'}\n        extra = set(os.environ) - allowed\n        self.assertEqual(extra, set())\n        self.assertEqual(os.path.basename(os.environ['HOME']), 'home')\n        self.assertEqual(os.path.basename(os.getcwd()), 'work')\n",
    )];
    let out = run_tests(Language::Python, &files, &tight(20))
        .await
        .expect("run");
    assert_eq!(
        (out.run.passed, out.run.failed),
        (1, 0),
        "{}",
        out.run.output
    );
}

#[tokio::test]
async fn timeout_kills_the_whole_process_group() {
    if skip_without(Language::Python) {
        return;
    }
    // The test spawns a grandchild that inherits the output pipes and outlives it; without a
    // group kill the runner would wait for the pipes to close for the full 60 seconds.
    let files = vec![f(
        "test_hang.py",
        "import subprocess, sys, time, unittest\nclass T(unittest.TestCase):\n    def test_hang(self):\n        subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(60)'])\n        time.sleep(60)\n",
    )];
    let started = std::time::Instant::now();
    let out = run_tests(Language::Python, &files, &tight(1))
        .await
        .expect("run");
    assert!(out.run.timed_out);
    assert!(out.run.output.contains("timed out"));
    assert!(
        started.elapsed() < Duration::from_secs(15),
        "took {:?}",
        started.elapsed()
    );
}

#[tokio::test]
async fn output_is_capped() {
    if skip_without(Language::Python) {
        return;
    }
    let files = vec![f(
        "test_loud.py",
        "import unittest\nclass T(unittest.TestCase):\n    def test_loud(self):\n        print('x' * 2_000_000)\n        self.fail('end marker')\n",
    )];
    let out = run_tests(
        Language::Python,
        &files,
        &RunLimits {
            timeout: Duration::from_secs(20),
            output_cap: 4096,
        },
    )
    .await
    .expect("run");
    assert!(
        out.run.output.len() <= 4096 + 64,
        "{}",
        out.run.output.len()
    );
    // The summary survives even though the middle was cut.
    assert_eq!(out.run.failed, 1);
}

#[tokio::test]
async fn invalid_paths_are_refused_before_writing() {
    let files = vec![f("../outside.py", "x")];
    let err = run_tests(Language::Python, &files, &tight(5))
        .await
        .expect_err("error");
    assert!(
        matches!(err, RunError::InvalidFile(_)) || matches!(err, RunError::ToolchainMissing { .. }),
        "{err}"
    );
}

#[tokio::test]
async fn typescript_task_end_to_end() {
    if skip_without(Language::TypeScript) {
        return;
    }
    let task = CodeTask {
        language: Language::TypeScript,
        prompt_markdown: "Implement add in add.ts".into(),
        starter: vec![f(
            "add.ts",
            "export function add(a: number, b: number): number {\n  throw new Error('todo');\n}\n",
        )],
        reference: vec![f(
            "add.ts",
            "export function add(a: number, b: number): number {\n  return a + b;\n}\n",
        )],
        hidden_tests: vec![f(
            "add.test.ts",
            "import { test, expect } from 'bun:test';\nimport { add } from './add';\ntest('adds', () => { expect(add(1, 2)).toBe(3); });\ntest('adds negatives', () => { expect(add(-1, -2)).toBe(-3); });\n",
        )],
        rubric: None,
    };
    let solver = FakeSolver::new(
        AgentKind::Codex,
        "File: add.ts\n```ts\nexport function add(a: number, b: number): number {\n  return a + b;\n}\n```\n",
    );
    let v = verify_code_task(
        &task,
        &[],
        &solvers(vec![solver]),
        AgentKind::Claude,
        &opts(),
    )
    .await;
    assert!(matches!(v, Verification::Passed { .. }), "{v:?}");
}

#[tokio::test]
async fn rust_task_end_to_end() {
    if skip_without(Language::Rust) {
        return;
    }
    let task = CodeTask {
        language: Language::Rust,
        prompt_markdown: "Implement `add` in src/lib.rs".into(),
        starter: vec![f(
            "src/lib.rs",
            "pub fn add(a: i32, b: i32) -> i32 {\n    todo!()\n}\n",
        )],
        reference: vec![f(
            "src/lib.rs",
            "pub fn add(a: i32, b: i32) -> i32 {\n    a + b\n}\n",
        )],
        hidden_tests: vec![f(
            "tests/add.rs",
            "use task::add;\n\n#[test]\nfn adds() {\n    assert_eq!(add(1, 2), 3);\n}\n\n#[test]\nfn negatives() {\n    assert_eq!(add(-1, -2), -3);\n}\n",
        )],
        rubric: None,
    };
    let solver = FakeSolver::new(
        AgentKind::Codex,
        "File: src/lib.rs\n```rust\npub fn add(a: i32, b: i32) -> i32 {\n    a + b\n}\n```\n",
    );
    let o = VerifyOptions {
        limits: tight(120),
        solver_timeout_secs: 5,
    };
    let v = verify_code_task(&task, &[], &solvers(vec![solver]), AgentKind::Claude, &o).await;
    assert!(matches!(v, Verification::Passed { .. }), "{v:?}");
}

#[tokio::test]
async fn go_task_end_to_end() {
    if skip_without(Language::Go) {
        return;
    }
    let task = CodeTask {
        language: Language::Go,
        prompt_markdown: "Implement Add in add.go (package task)".into(),
        starter: vec![f(
            "add.go",
            "package task\n\nfunc Add(a, b int) int {\n\tpanic(\"todo\")\n}\n",
        )],
        reference: vec![f(
            "add.go",
            "package task\n\nfunc Add(a, b int) int {\n\treturn a + b\n}\n",
        )],
        hidden_tests: vec![f(
            "add_test.go",
            "package task\n\nimport \"testing\"\n\nfunc TestAdd(t *testing.T) {\n\tif Add(1, 2) != 3 {\n\t\tt.Fatal(\"bad\")\n\t}\n}\n\nfunc TestAddNeg(t *testing.T) {\n\tif Add(-1, -2) != -3 {\n\t\tt.Fatal(\"bad\")\n\t}\n}\n",
        )],
        rubric: None,
    };
    let solver = FakeSolver::new(
        AgentKind::Codex,
        "File: add.go\n```go\npackage task\n\nfunc Add(a, b int) int {\n\treturn a + b\n}\n```\n",
    );
    let o = VerifyOptions {
        limits: tight(120),
        solver_timeout_secs: 5,
    };
    let v = verify_code_task(&task, &[], &solvers(vec![solver]), AgentKind::Claude, &o).await;
    assert!(matches!(v, Verification::Passed { .. }), "{v:?}");
}

#[test]
fn missing_toolchain_message_is_actionable() {
    let e = RunError::ToolchainMissing {
        language: Language::Go,
        program: "go",
    };
    let msg = run_failure(&e);
    assert!(
        msg.contains("task rejected") && msg.contains("`go`") && msg.contains("PATH"),
        "{msg}"
    );
}

/// The bubblewrap path: when bwrap works on this host, tests must run under it, with no
/// network and a read-only filesystem outside the run's own temp dir.
#[tokio::test]
async fn bubblewrap_sandbox_blocks_network_and_outside_writes() {
    if skip_without(Language::Python) {
        return;
    }
    if crate::runner::bwrap_usable().is_none() {
        eprintln!("skipping: bubblewrap is not installed or not usable here");
        return;
    }
    let files = vec![f(
        "test_sandbox.py",
        r#"import socket, unittest
class T(unittest.TestCase):
    def test_no_network(self):
        s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        s.settimeout(2)
        with self.assertRaises(OSError):
            s.connect(('1.1.1.1', 53))
    def test_system_is_read_only(self):
        with self.assertRaises(OSError):
            open('/usr/tutorio_sandbox_probe', 'w')
    def test_work_dir_is_writable(self):
        with open('probe.txt', 'w') as fh:
            fh.write('ok')
"#,
    )];
    let out = run_tests(Language::Python, &files, &tight(20))
        .await
        .expect("run");
    assert_eq!(out.sandbox, crate::Sandbox::Bubblewrap);
    assert_eq!(
        (out.run.passed, out.run.failed, out.run.timed_out),
        (3, 0, false),
        "{}",
        out.run.output
    );
}

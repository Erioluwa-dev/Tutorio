//! The checks a generated task must pass before the learner sees it (D-8):
//! structure, reference passes, starter fails, an independent solver passes.

use std::sync::Arc;
use std::time::Duration;

use contracts::{
    AgentKind, CheckKind, CheckRecord, CodeTask, SolveRequest, Solver, SourceFile, Task, TestRun,
    Verification, WrittenTask,
};

use crate::paths::merge_files;
use crate::runner::{RunError, RunLimits, run_tests};
use crate::solve::{
    code_solver_prompt, parse_review, parse_solution_files, pick_solver, rubric_review_prompt,
};
use crate::structure::{check_structure, structure_problems};

#[derive(Clone, Debug)]
pub struct VerifyOptions {
    pub limits: RunLimits,
    /// How long a solver may take to answer.
    pub solver_timeout_secs: u64,
}

impl Default for VerifyOptions {
    fn default() -> Self {
        Self {
            limits: RunLimits::default(),
            solver_timeout_secs: 300,
        }
    }
}

fn record(check: CheckKind, ok: bool, detail: impl Into<String>) -> CheckRecord {
    CheckRecord {
        check,
        ok,
        detail: detail.into(),
    }
}

fn finish(checks: Vec<CheckRecord>) -> Verification {
    match checks.iter().find(|c| !c.ok) {
        None => Verification::Passed { checks },
        Some(bad) => {
            let reason = format!("{:?} failed: {}", bad.check, bad.detail);
            Verification::Failed { checks, reason }
        }
    }
}

fn describe_run(run: &TestRun) -> String {
    if run.timed_out {
        return "timed out".to_string();
    }
    format!("{} passed, {} failed", run.passed, run.failed)
}

/// Last lines of test output, to show the agent why a run failed.
fn tail(output: &str) -> String {
    let lines: Vec<&str> = output.lines().collect();
    let start = lines.len().saturating_sub(15);
    lines[start..].join("\n")
}

fn run_failure(e: &RunError) -> String {
    match e {
        RunError::ToolchainMissing { .. } => format!("task rejected: {e}"),
        other => other.to_string(),
    }
}

/// Verifies any task. `hints` are the exercise's hints (empty for exam items).
pub async fn verify_task(
    task: &Task,
    hints: &[String],
    solvers: &[Arc<dyn Solver>],
    author: AgentKind,
    opts: &VerifyOptions,
) -> Verification {
    match task {
        Task::Code(c) => verify_code_task(c, hints, solvers, author, opts).await,
        Task::Written(w) => verify_written_task(w, hints, solvers, author, opts).await,
    }
}

/// Structure, then the reference passes the hidden tests, the starter fails them, and a solver
/// that never saw the reference solves it. Stops at the first failing check so the agent gets one
/// clear thing to fix.
pub async fn verify_code_task(
    task: &CodeTask,
    hints: &[String],
    solvers: &[Arc<dyn Solver>],
    author: AgentKind,
    opts: &VerifyOptions,
) -> Verification {
    let mut checks = Vec::new();

    let structure = check_structure(&Task::Code(task.clone()), hints);
    let ok = structure.ok;
    checks.push(structure);
    if !ok {
        return finish(checks);
    }

    // Reference + hidden tests must pass.
    let reference_files = merge_files(
        &merge_files(&task.starter, &task.reference),
        &task.hidden_tests,
    );
    match run_tests(task.language, &reference_files, &opts.limits).await {
        Err(e) => {
            checks.push(record(CheckKind::ReferencePasses, false, run_failure(&e)));
            return finish(checks);
        }
        Ok(out) => {
            let passed = out.run.passed > 0 && out.run.failed == 0 && !out.run.timed_out;
            let detail = if passed {
                format!(
                    "reference solution: {}; {}",
                    describe_run(&out.run),
                    out.sandbox.describe()
                )
            } else {
                format!(
                    "the reference solution does not pass its own hidden tests ({}); test output:\n{}",
                    describe_run(&out.run),
                    tail(&out.run.output)
                )
            };
            checks.push(record(CheckKind::ReferencePasses, passed, detail));
            if !passed {
                return finish(checks);
            }
        }
    }

    // Starter + hidden tests must fail at least one test, or there is nothing to solve.
    let starter_files = merge_files(&task.starter, &task.hidden_tests);
    match run_tests(task.language, &starter_files, &opts.limits).await {
        Err(e) => {
            checks.push(record(CheckKind::StarterFails, false, run_failure(&e)));
            return finish(checks);
        }
        Ok(out) => {
            let fails = out.run.failed > 0 || out.run.timed_out;
            let detail = if fails {
                format!(
                    "starter fails as expected ({}); {}",
                    describe_run(&out.run),
                    out.sandbox.describe()
                )
            } else {
                format!(
                    "the starter files already pass the hidden tests ({}), so the learner would have nothing to do; make the starter incomplete",
                    describe_run(&out.run)
                )
            };
            checks.push(record(CheckKind::StarterFails, fails, detail));
            if !fails {
                return finish(checks);
            }
        }
    }

    checks.push(independent_solve(task, solvers, author, opts).await);
    finish(checks)
}

async fn ask(
    solver: &Arc<dyn Solver>,
    prompt: String,
    opts: &VerifyOptions,
) -> Result<String, String> {
    let req = SolveRequest {
        prompt,
        timeout_secs: opts.solver_timeout_secs,
    };
    // The solver has its own timeout; this is a backstop so a hung driver cannot hang a tool call.
    match tokio::time::timeout(
        Duration::from_secs(opts.solver_timeout_secs + 15),
        solver.solve(req),
    )
    .await
    {
        Ok(Ok(reply)) => Ok(reply),
        Ok(Err(e)) => Err(format!("the solver failed: {e}")),
        Err(_) => Err(format!(
            "the solver did not answer within {}s",
            opts.solver_timeout_secs
        )),
    }
}

async fn independent_solve(
    task: &CodeTask,
    solvers: &[Arc<dyn Solver>],
    author: AgentKind,
    opts: &VerifyOptions,
) -> CheckRecord {
    let Some((solver, fallback)) = pick_solver(solvers, |s| s.kind(), author) else {
        return record(
            CheckKind::IndependentSolve,
            false,
            "no solver is configured, so the task could not be solved independently",
        );
    };
    let who = if fallback {
        format!(
            "same-family fallback ({:?}, a fresh context-free session)",
            solver.kind()
        )
    } else {
        format!("{:?}", solver.kind())
    };

    let reply = match ask(solver, code_solver_prompt(task), opts).await {
        Ok(r) => r,
        Err(e) => return record(CheckKind::IndependentSolve, false, format!("{who}: {e}")),
    };
    let (solution, skipped) = parse_solution_files(&reply);
    if solution.is_empty() {
        let mut detail = format!("{who}: the reply contained no `File: <path>` code blocks to run");
        if !skipped.is_empty() {
            detail.push_str(&format!(" (dropped: {})", skipped.join("; ")));
        }
        return record(CheckKind::IndependentSolve, false, detail);
    }
    // Hidden tests go on last so the solver cannot replace them.
    let files: Vec<SourceFile> =
        merge_files(&merge_files(&task.starter, &solution), &task.hidden_tests);
    match run_tests(task.language, &files, &opts.limits).await {
        Err(e) => record(
            CheckKind::IndependentSolve,
            false,
            format!("{who}: {}", run_failure(&e)),
        ),
        Ok(out) => {
            let passed = out.run.passed > 0 && out.run.failed == 0 && !out.run.timed_out;
            let detail = if passed {
                format!(
                    "{who} solved it from the prompt and starter alone ({})",
                    describe_run(&out.run)
                )
            } else {
                format!(
                    "{who} could not solve it from the prompt and starter alone ({}); either the prompt is ambiguous or the hidden tests check something it does not say. Test output:\n{}",
                    describe_run(&out.run),
                    tail(&out.run.output)
                )
            };
            record(CheckKind::IndependentSolve, passed, detail)
        }
    }
}

/// Structure, then a different agent confirms the rubric is answerable and unambiguous.
pub async fn verify_written_task(
    task: &WrittenTask,
    hints: &[String],
    solvers: &[Arc<dyn Solver>],
    author: AgentKind,
    opts: &VerifyOptions,
) -> Verification {
    let mut checks = Vec::new();
    let structure = check_structure(&Task::Written(task.clone()), hints);
    let ok = structure.ok;
    checks.push(structure);
    if !ok {
        return finish(checks);
    }

    let Some((solver, fallback)) = pick_solver(solvers, |s| s.kind(), author) else {
        checks.push(record(
            CheckKind::RubricReview,
            false,
            "no solver is configured, so the rubric could not be reviewed",
        ));
        return finish(checks);
    };
    let who = if fallback {
        format!(
            "same-family fallback ({:?}, a fresh context-free session)",
            solver.kind()
        )
    } else {
        format!("{:?}", solver.kind())
    };
    let check = match ask(solver, rubric_review_prompt(task), opts).await {
        Err(e) => record(CheckKind::RubricReview, false, format!("{who}: {e}")),
        Ok(reply) => match parse_review(&reply) {
            Err(e) => record(CheckKind::RubricReview, false, format!("{who}: {e}")),
            Ok((true, reason)) => record(
                CheckKind::RubricReview,
                true,
                format!("{who} judged the rubric answerable and unambiguous. {reason}")
                    .trim()
                    .to_string(),
            ),
            Ok((false, reason)) => record(
                CheckKind::RubricReview,
                false,
                format!(
                    "{who} found a problem with the rubric: {}",
                    if reason.is_empty() {
                        "no reason given"
                    } else {
                        &reason
                    }
                ),
            ),
        },
    };
    checks.push(check);
    finish(checks)
}

/// Whether the structural checks alone would pass; cheap pre-check for callers.
pub fn structure_ok(task: &Task, hints: &[String]) -> bool {
    structure_problems(task, hints).is_empty()
}

#[cfg(test)]
mod tests;

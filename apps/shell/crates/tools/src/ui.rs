//! Messages from the shell (`FromUi`): submitting work and asking for hints.

use std::sync::Arc;

use contracts::{AttemptTarget, ConceptId, EventBody, FromUi, GradingMode, Task, ToUi};
use time::OffsetDateTime;

use crate::state::{Pending, Shared};
use crate::workspace::{self, ANSWER_FILE, ANSWER_TEMPLATE};

pub(crate) async fn run(
    shared: Arc<Shared>,
    mut from_ui: tokio::sync::mpsc::UnboundedReceiver<FromUi>,
) {
    while let Some(msg) = from_ui.recv().await {
        // Each message on its own task: a submission runs tests and may take seconds, and a
        // hint request must not wait behind it.
        let shared = shared.clone();
        tokio::spawn(async move {
            match msg {
                FromUi::Submit { target } => submit(&shared, target).await,
                FromUi::RequestHint { exercise } => hint(&shared, exercise),
            }
        });
    }
}

fn reject(shared: &Shared, what: &str, reason: impl Into<String>) {
    // If the shell is gone there is nobody to tell.
    let _ = shared.ui(ToUi::Rejected {
        what: what.to_string(),
        reason: reason.into(),
    });
}

fn hint(shared: &Shared, exercise: contracts::ExerciseId) {
    let Some(ex) = shared.store.exercise(exercise) else {
        return reject(
            shared,
            "hint",
            format!("exercise {exercise} does not exist"),
        );
    };
    let shown = shared.store.hints_shown(exercise);
    let next = usize::from(shown) + 1;
    let Some(text) = ex.hints.get(next - 1) else {
        return reject(shared, "hint", "there are no more hints for this exercise");
    };
    // Levels are 1-based and capped by the contract's three hints, so this fits a u8.
    let level = u8::try_from(next).unwrap_or(u8::MAX);
    if let Err(e) = shared.append(EventBody::HintShown { exercise, level }) {
        return reject(shared, "hint", format!("could not record the hint: {e:?}"));
    }
    let _ = shared.ui(ToUi::Hint {
        exercise,
        level,
        text: text.clone(),
    });
}

struct Resolved {
    concept: ConceptId,
    task: Task,
    mode: GradingMode,
    hints_used: u8,
    dir: std::path::PathBuf,
}

fn resolve(shared: &Shared, target: &AttemptTarget) -> Result<Resolved, String> {
    match target {
        AttemptTarget::Exercise { id } => {
            let ex = shared
                .store
                .exercise(*id)
                .ok_or_else(|| format!("exercise {id} does not exist"))?;
            Ok(Resolved {
                concept: ex.concept,
                task: ex.task,
                mode: GradingMode::Learning,
                hints_used: shared.store.hints_shown(*id),
                dir: shared.exercise_dir(*id),
            })
        }
        AttemptTarget::ExamItem { exam, index } => {
            let e = shared
                .store
                .exam(*exam)
                .ok_or_else(|| format!("exam {exam} does not exist"))?;
            let item = e
                .items
                .get(*index)
                .ok_or_else(|| format!("exam {exam} has no item {index}"))?;
            Ok(Resolved {
                concept: item.concept,
                task: item.task.clone(),
                mode: GradingMode::Exam,
                // Exams give no hints.
                hints_used: 0,
                dir: shared.exam_item_dir(*exam, *index),
            })
        }
    }
}

/// Snapshots the workspace, runs the hidden tests (code tasks) and parks the result until the
/// agent grades it. The tests run on a copy in a fresh temp dir; hidden tests go on top of the
/// learner's files last, so the learner cannot shadow them.
async fn submit(shared: &Shared, target: AttemptTarget) {
    let r = match resolve(shared, &target) {
        Ok(r) => r,
        Err(e) => return reject(shared, "submission", e),
    };
    let dir = r.dir.clone();
    let snap = match tokio::task::spawn_blocking(move || workspace::snapshot(&dir)).await {
        Ok(Ok(s)) => s,
        Ok(Err(e)) => return reject(shared, "submission", e),
        Err(e) => return reject(shared, "submission", format!("snapshot task failed: {e}")),
    };

    let (tests, rubric, is_code) = match &r.task {
        Task::Code(c) => {
            let files = verify::merge_files(&snap.files, &c.hidden_tests);
            match verify::run_tests(c.language, &files, &shared.verify.limits).await {
                Ok(out) => (Some(out.run), c.rubric.clone(), true),
                Err(e) => return reject(shared, "submission", e.to_string()),
            }
        }
        Task::Written(w) => {
            let answered = snap.files.iter().any(|f| {
                let body = f.content.trim();
                !body.is_empty() && !(f.path == ANSWER_FILE && body == ANSWER_TEMPLATE.trim())
            });
            if !answered {
                return reject(
                    shared,
                    "submission",
                    format!("there is no answer yet: write it in {ANSWER_FILE}"),
                );
            }
            (None, Some(w.rubric.clone()), false)
        }
    };

    let saved = shared.put_pending(Pending {
        target: target.clone(),
        concept: r.concept,
        rubric,
        is_code,
        mode: r.mode,
        hints_used: r.hints_used,
        tests: tests.clone(),
        submitted_at: OffsetDateTime::now_utc(),
    });
    if let Err(e) = saved {
        return reject(
            shared,
            "submission",
            format!("could not save the submission: {e:?}"),
        );
    }
    let _ = shared.ui(ToUi::Submitted { target, tests });
}

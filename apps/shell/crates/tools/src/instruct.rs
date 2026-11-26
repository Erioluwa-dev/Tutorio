//! Turns the engine's `NextAction` into a plain instruction for the agent. The action is decided
//! by code; this only words it, and adds "wait" cases the engine does not know about (an exercise
//! already created and not yet attempted, a submission waiting to be graded).

use contracts::{AttemptTarget, ConceptId, Course, LearnerView, NextAction};
use serde_json::{Value, json};

use crate::state::{Shared, ToolError, ToolResult, target_key};

fn title(course: &Course, id: ConceptId) -> String {
    course
        .concepts
        .iter()
        .find(|c| c.id == id)
        .map_or_else(|| id.to_string(), |c| c.title.clone())
}

/// Exercises of the concept the learner has not attempted yet.
pub(crate) fn unattempted_exercises(
    shared: &Shared,
    concept: ConceptId,
) -> Vec<contracts::Exercise> {
    let attempts = shared.store.attempts(concept).unwrap_or_default();
    shared
        .store
        .exercises(concept)
        .unwrap_or_default()
        .into_iter()
        .filter(|e| {
            !attempts
                .iter()
                .any(|a| a.target == AttemptTarget::Exercise { id: e.id })
        })
        .collect()
}

fn unattempted_exam(shared: &Shared, course: &Course) -> Option<contracts::Exam> {
    shared
        .store
        .exams(course.id)
        .unwrap_or_default()
        .into_iter()
        .find(|e| {
            e.items.iter().enumerate().any(|(index, item)| {
                let attempts = shared.store.attempts(item.concept).unwrap_or_default();
                !attempts
                    .iter()
                    .any(|a| a.target == AttemptTarget::ExamItem { exam: e.id, index })
            })
        })
}

pub(crate) fn target_json(t: &AttemptTarget) -> Value {
    serde_json::to_value(t).unwrap_or(Value::Null)
}

/// `{next_action, instruction, waiting_on_learner, pending_submissions}` for a course.
pub(crate) fn next_step(shared: &Shared, course: &Course) -> ToolResult {
    let action = shared
        .store
        .next_action(course.id)
        .map_err(|e| ToolError::Internal(e.to_string()))?;
    let pending: Vec<_> = shared
        .all_pending()
        .into_iter()
        .filter(|p| course.concepts.iter().any(|c| c.id == p.concept))
        .collect();
    let pending_json: Vec<Value> = pending.iter().map(|p| target_json(&p.target)).collect();

    let (instruction, waiting) = if let Some(p) = pending.first() {
        (
            format!(
                "A learner submission is waiting to be graded ({}). Read it with read_workspace, judge each rubric criterion, then call grade_submission with this target. Do not create new content until it is graded.",
                target_key(&p.target)
            ),
            false,
        )
    } else {
        describe(shared, course, &action)
    };
    Ok(json!({
        "next_action": action,
        "instruction": instruction,
        "waiting_on_learner": waiting,
        "pending_submissions": pending_json,
    }))
}

/// The instruction, and whether the right move is to wait for the learner.
fn describe(shared: &Shared, course: &Course, action: &NextAction) -> (String, bool) {
    match action {
        NextAction::Teach { concept } => {
            let desc = course.concepts.iter().find(|c| c.id == *concept).map(|c| c.description.as_str()).unwrap_or("");
            (
                format!(
                    "Write a lesson for \"{}\" (concept_id {concept}) with write_lesson. {desc}",
                    title(course, *concept)
                ),
                false,
            )
        }
        NextAction::Reteach { concept, misconception } => (
            format!(
                "The learner holds a misconception about \"{}\" (concept_id {concept}): \"{misconception}\". Write a short re-teach lesson aimed squarely at it with write_lesson, setting reteach_of to exactly that text. When the learner no longer shows it, call resolve_misconception.",
                title(course, *concept)
            ),
            false,
        ),
        NextAction::Practice { concept } | NextAction::Transfer { concept } | NextAction::Review { concept } => {
            let (role, what) = match action {
                NextAction::Practice { .. } => ("practice", "a practice exercise on the concept as taught, at a manageable difficulty"),
                NextAction::Transfer { .. } => ("transfer", "a transfer exercise: the same idea in a new situation that looks different from earlier exercises"),
                _ => ("review", "a short review exercise that checks recall without hints; the concept is due for a spaced review"),
            };
            if let Some(waiting) = unattempted_exercises(shared, *concept).first() {
                return (
                    format!(
                        "Exercise \"{}\" (exercise_id {}) is already waiting for the learner on \"{}\". Do not create another; tell the learner it is ready and wait for their submission.",
                        waiting.title,
                        waiting.id,
                        title(course, *concept)
                    ),
                    true,
                );
            }
            let done = shared.store.exercises(*concept).map(|e| e.len()).unwrap_or(0);
            (
                format!(
                    "Create {what} for \"{}\" (concept_id {concept}) with create_exercise, role \"{role}\". {} existing exercise(s): vary the angle. Prefer a code task when the concept can be shown in code.",
                    title(course, *concept),
                    done
                ),
                false,
            )
        }
        NextAction::Exam { course: course_id } => {
            if let Some(exam) = unattempted_exam(shared, course) {
                return (
                    format!("Exam \"{}\" (exam_id {}) is ready; wait for the learner to work through it.", exam.title, exam.id),
                    true,
                );
            }
            (
                format!(
                    "Every concept is proficient. Create a final exam for course {course_id} with create_exam: one item per concept (more for the central ones), mixing code and written items, points weighted by importance."
                ),
                false,
            )
        }
        NextAction::Complete => (
            "The course is complete. Congratulate the learner briefly and ask what they want to study next (ask_learner).".to_string(),
            false,
        ),
    }
}

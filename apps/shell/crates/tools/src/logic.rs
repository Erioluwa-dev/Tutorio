//! What each tool does. Handlers in `server.rs` only decode arguments and call these.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use contracts::{
    Attempt, AttemptId, AttemptTarget, CheckKind, Concept, ConceptId, ConceptState, Course,
    CourseId, CourseRequest, EventBody, Exam, ExamId, ExamItem, Exercise, ExerciseId, GradingMode,
    LearnerView, Lesson, LessonId, MasteryState, Outcome, Task, ToUi, Verification,
};
use serde_json::{Value, json};
use time::OffsetDateTime;
use time::format_description::well_known::Rfc3339;
use tokio::sync::{Semaphore, oneshot};

use crate::args::{
    AskLearnerArgs, CourseArg, CreateCourseOutlineArgs, CreateExamArgs, CreateExerciseArgs,
    GradeSubmissionArgs, MisconceptionArgs, ReadWorkspaceArgs, RequiredCourseArg, WriteLessonArgs,
    concept_id, exam_id, exercise_id, parse_uuid,
};
use crate::instruct::{next_step, unattempted_exercises};
use crate::state::{Shared, ToolError, ToolResult, user};
use crate::workspace::{self, ANSWER_FILE, ANSWER_TEMPLATE};

const MAX_LESSON_BYTES: usize = 100 * 1024;
const MAX_MISCONCEPTION_CHARS: usize = 300;
const MAX_EXAM_ITEMS: usize = 20;
/// How many exam items are verified at once: enough to overlap solver waits, few enough not to
/// start a dozen compilers together.
const EXAM_VERIFY_PARALLELISM: usize = 3;

fn fmt_time(t: OffsetDateTime) -> String {
    t.format(&Rfc3339).unwrap_or_else(|_| t.to_string())
}

fn author_name(shared: &Shared) -> String {
    match serde_json::to_value(shared.author) {
        Ok(Value::String(s)) => s,
        _ => format!("{:?}", shared.author).to_lowercase(),
    }
}

fn course_by_id(shared: &Shared, id: &str) -> Result<Course, ToolError> {
    let cid = CourseId(parse_uuid(id, "course_id")?);
    match shared.store.course(cid) {
        Ok(Some(c)) => Ok(c),
        Ok(None) => user(format!(
            "no course has course_id {id}; call get_learner_state with no arguments to list the courses"
        )),
        Err(e) => Err(ToolError::Internal(e.to_string())),
    }
}

/// Finds a concept and its course from a concept id string.
fn concept_by_id(shared: &Shared, id: &str) -> Result<(Course, Concept), ToolError> {
    let cid = concept_id(id)?;
    let unknown = || {
        ToolError::User(format!(
            "no concept has concept_id {id}; use a concept_id from create_course_outline or get_learner_state"
        ))
    };
    let course_id = shared.store.course_of_concept(cid).ok_or_else(unknown)?;
    let course = shared
        .store
        .course(course_id)
        .map_err(|e| ToolError::Internal(e.to_string()))?
        .ok_or_else(unknown)?;
    let concept = course
        .concepts
        .iter()
        .find(|c| c.id == cid)
        .cloned()
        .ok_or_else(unknown)?;
    Ok((course, concept))
}

fn state_json(s: &ConceptState) -> Value {
    json!({
        "concept_id": s.concept,
        "state": s.state,
        "evidence": s.evidence,
        "open_misconceptions": s.open_misconceptions,
        "next_review_at": s.next_review_at.map(fmt_time),
    })
}

fn test_json(t: &contracts::TestRun) -> Value {
    json!({ "passed": t.passed, "failed": t.failed, "timed_out": t.timed_out, "output": t.output })
}

// ───────────────────────── read tools ─────────────────────────

pub(crate) fn get_learner_state(shared: &Shared, a: CourseArg) -> ToolResult {
    let Some(id) = a.course_id else {
        let courses = shared
            .store
            .courses()
            .map_err(|e| ToolError::Internal(e.to_string()))?;
        let list: Vec<Value> = courses
            .iter()
            .map(|c| json!({ "course_id": c.id, "title": c.title, "topic": c.request.topic, "concepts": c.concepts.len() }))
            .collect();
        return Ok(json!({ "courses": list }));
    };
    let course = course_by_id(shared, &id)?;
    let state = shared
        .store
        .learner_state(course.id)
        .map_err(|e| ToolError::Internal(e.to_string()))?;
    let concepts: Vec<Value> = course
        .concepts
        .iter()
        .map(|c| {
            let st = state.concepts.iter().find(|s| s.concept == c.id);
            let attempts = shared.store.attempts(c.id).map(|a| a.len()).unwrap_or(0);
            json!({
                "concept_id": c.id,
                "title": c.title,
                "description": c.description,
                "prerequisites": c.prerequisites,
                "expected_misconceptions": c.misconceptions,
                "mastery": st.map(state_json),
                "lessons": shared.store.lessons(c.id).map(|l| l.len()).unwrap_or(0),
                "exercises": shared.store.exercises(c.id).map(|l| l.len()).unwrap_or(0),
                "exercises_awaiting_learner": unattempted_exercises(shared, c.id).len(),
                "attempts": attempts,
            })
        })
        .collect();
    Ok(json!({
        "course": {
            "course_id": course.id,
            "title": course.title,
            "summary": course.summary,
            "topic": course.request.topic,
            "goal": course.request.goal,
            "level": course.request.level,
        },
        "concepts": concepts,
        "next": next_step(shared, &course)?,
    }))
}

pub(crate) fn next_action(shared: &Shared, a: RequiredCourseArg) -> ToolResult {
    let course = course_by_id(shared, &a.course_id)?;
    next_step(shared, &course)
}

// ───────────────────────── authoring tools ─────────────────────────

pub(crate) fn create_course_outline(shared: &Shared, a: CreateCourseOutlineArgs) -> ToolResult {
    for (label, v) in [("topic", &a.topic), ("goal", &a.goal), ("title", &a.title)] {
        if v.trim().is_empty() {
            return user(format!("`{label}` must not be empty"));
        }
    }
    let mut ids: HashMap<String, ConceptId> = HashMap::new();
    for c in &a.concepts {
        let key = c.key.trim();
        if key.is_empty() {
            return user("every concept needs a non-empty `key`");
        }
        if ids.insert(key.to_string(), ConceptId::new()).is_some() {
            return user(format!(
                "concept key `{key}` is used more than once; keys must be unique"
            ));
        }
    }
    let mut concepts = Vec::new();
    for c in &a.concepts {
        let mut prerequisites = Vec::new();
        for p in &c.prerequisites {
            match ids.get(p.trim()) {
                Some(id) => prerequisites.push(*id),
                None => {
                    return user(format!(
                        "concept `{}` lists prerequisite `{p}`, which is not the key of any concept in this outline",
                        c.key
                    ));
                }
            }
        }
        concepts.push(Concept {
            id: ids[c.key.trim()],
            title: c.title.clone(),
            description: c.description.clone(),
            prerequisites,
            misconceptions: c.misconceptions.clone(),
        });
    }
    let course = Course {
        id: CourseId::new(),
        request: CourseRequest {
            topic: a.topic,
            goal: a.goal,
            level: a.level.into(),
        },
        title: a.title,
        summary: a.summary,
        concepts,
        created_at: OffsetDateTime::now_utc(),
        author: author_name(shared),
    };
    if let Err(problems) = verify::check_outline(&course) {
        return user(format!(
            "The outline was rejected: {}. Fix these and call create_course_outline again.",
            problems.join("; ")
        ));
    }
    shared.append(EventBody::CourseCreated {
        course: Box::new(course.clone()),
    })?;
    shared.ui(ToUi::CourseReady { course: course.id })?;
    let listed: Vec<Value> = a
        .concepts
        .iter()
        .map(|c| json!({ "key": c.key.trim(), "concept_id": ids[c.key.trim()], "title": c.title }))
        .collect();
    Ok(json!({
        "course_id": course.id,
        "concepts": listed,
        "next": next_step(shared, &course)?,
    }))
}

pub(crate) fn write_lesson(shared: &Shared, a: WriteLessonArgs) -> ToolResult {
    let (course, concept) = concept_by_id(shared, &a.concept_id)?;
    if a.title.trim().is_empty() || a.body_markdown.trim().is_empty() {
        return user("`title` and `body_markdown` must not be empty");
    }
    if a.body_markdown.len() > MAX_LESSON_BYTES {
        return user(format!(
            "the lesson is {} bytes; the limit is {MAX_LESSON_BYTES}. Split it or tighten it.",
            a.body_markdown.len()
        ));
    }
    let reteach_of = a
        .reteach_of
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    if let Some(target) = &reteach_of {
        let open = shared.store.open_misconceptions(concept.id);
        if !open.iter().any(|m| m.eq_ignore_ascii_case(target)) {
            return user(format!(
                "reteach_of must be one of the open misconceptions for this concept, exactly as written. Open now: {open:?}"
            ));
        }
    }
    let lesson = Lesson {
        id: LessonId::new(),
        concept: concept.id,
        title: a.title,
        body_markdown: a.body_markdown,
        reteach_of,
        created_at: OffsetDateTime::now_utc(),
    };
    shared.append(EventBody::LessonWritten {
        lesson: Box::new(lesson.clone()),
    })?;
    shared.ui(ToUi::LessonReady { lesson: lesson.id })?;
    Ok(json!({ "lesson_id": lesson.id, "next": next_step(shared, &course)? }))
}

fn check_lines(v: &Verification) -> (Vec<Value>, Option<(String, String)>) {
    let checks = match v {
        Verification::Passed { checks } | Verification::Failed { checks, .. } => checks,
    };
    let rows = checks
        .iter()
        .map(|c| json!({ "check": c.check, "ok": c.ok, "detail": c.detail }))
        .collect();
    let failed = checks
        .iter()
        .find(|c| !c.ok)
        .map(|c| (check_name(c.check).to_string(), c.detail.clone()));
    (rows, failed)
}

fn check_name(c: CheckKind) -> &'static str {
    match c {
        CheckKind::Structure => "structure",
        CheckKind::ReferencePasses => "reference_passes",
        CheckKind::StarterFails => "starter_fails",
        CheckKind::IndependentSolve => "independent_solve",
        CheckKind::RubricReview => "rubric_review",
    }
}

/// What the learner's screen may say about a rejection: which check, one line. The detail can
/// contain test output (and so hidden test text), which only the authoring agent should see.
fn ui_reason(failed: &Option<(String, String)>) -> String {
    match failed {
        Some((check, detail)) => {
            let first = detail.lines().next().unwrap_or("");
            let first: String = first.chars().take(160).collect();
            format!("verification failed at `{check}`: {first}")
        }
        None => "verification failed".to_string(),
    }
}

fn starter_files(task: &Task) -> Vec<contracts::SourceFile> {
    match task {
        Task::Code(c) => c.starter.clone(),
        Task::Written(_) => vec![contracts::SourceFile {
            path: ANSWER_FILE.into(),
            content: ANSWER_TEMPLATE.into(),
        }],
    }
}

async fn write_workspace(
    dir: std::path::PathBuf,
    files: Vec<contracts::SourceFile>,
) -> Result<(), ToolError> {
    tokio::task::spawn_blocking(move || workspace::write_files(&dir, &files))
        .await
        .map_err(|e| ToolError::Internal(format!("workspace task failed: {e}")))?
        .map_err(ToolError::Internal)
}

fn rejection_message(what: &str, rows: &[Value], failed: &Option<(String, String)>) -> String {
    let (check, detail) = failed
        .clone()
        .unwrap_or_else(|| ("unknown".into(), "no detail".into()));
    let summary: Vec<String> = rows
        .iter()
        .map(|r| {
            format!(
                "- {}: {}",
                r["check"].as_str().unwrap_or("?"),
                if r["ok"].as_bool() == Some(true) {
                    "ok"
                } else {
                    "FAILED"
                }
            )
        })
        .collect();
    format!(
        "{what} was rejected at the `{check}` check, so the learner has not seen it. Nothing was saved.\n\n{detail}\n\nChecks run:\n{}\n\nFix the problem and call the tool again with the corrected content.",
        summary.join("\n")
    )
}

pub(crate) async fn create_exercise(shared: &Shared, a: CreateExerciseArgs) -> ToolResult {
    let (course, concept) = concept_by_id(shared, &a.concept_id)?;
    if a.title.trim().is_empty() {
        return user("`title` must not be empty");
    }
    let task: Task = a.task.into();
    let verification = verify::verify_task(
        &task,
        &a.hints,
        &shared.solvers,
        shared.author,
        &shared.verify,
    )
    .await;
    let (rows, failed) = check_lines(&verification);
    let Verification::Passed { .. } = &verification else {
        let reason = match &verification {
            Verification::Failed { reason, .. } => reason.clone(),
            Verification::Passed { .. } => String::new(),
        };
        shared.append(EventBody::ExerciseRejected {
            concept: concept.id,
            reason,
        })?;
        shared.ui(ToUi::Rejected {
            what: format!("exercise \"{}\"", a.title),
            reason: ui_reason(&failed),
        })?;
        return user(rejection_message("The exercise", &rows, &failed));
    };
    let exercise = Exercise {
        id: ExerciseId::new(),
        concept: concept.id,
        role: a.role.into(),
        title: a.title,
        task,
        hints: a.hints,
        verification,
        created_at: OffsetDateTime::now_utc(),
    };
    let dir = shared.exercise_dir(exercise.id);
    // The starter goes on disk before the event, so a saved exercise always has a workspace.
    write_workspace(dir.clone(), starter_files(&exercise.task)).await?;
    shared.append(EventBody::ExerciseCreated {
        exercise: Box::new(exercise.clone()),
    })?;
    shared.ui(ToUi::ExerciseReady {
        exercise: exercise.id,
        workspace: dir,
    })?;
    Ok(json!({
        "status": "accepted",
        "exercise_id": exercise.id,
        "checks": rows,
        "message": "The exercise passed verification and is ready for the learner. Wait for their submission; do not create another exercise for this concept meanwhile.",
        "next": next_step(shared, &course)?,
    }))
}

pub(crate) async fn create_exam(shared: &Arc<Shared>, a: CreateExamArgs) -> ToolResult {
    let course = course_by_id(shared, &a.course_id)?;
    if a.title.trim().is_empty() {
        return user("`title` must not be empty");
    }
    if a.items.is_empty() || a.items.len() > MAX_EXAM_ITEMS {
        return user(format!(
            "an exam needs between 1 and {MAX_EXAM_ITEMS} items, this has {}",
            a.items.len()
        ));
    }
    let mut parsed: Vec<(ConceptId, String, Task, u32)> = Vec::new();
    for (i, item) in a.items.into_iter().enumerate() {
        let cid = concept_id(&item.concept_id)?;
        if !course.concepts.iter().any(|c| c.id == cid) {
            return user(format!(
                "item {i}: concept_id {cid} is not a concept of this course"
            ));
        }
        if item.points == 0 {
            return user(format!("item {i}: `points` must be positive"));
        }
        if item.title.trim().is_empty() {
            return user(format!("item {i}: `title` must not be empty"));
        }
        parsed.push((cid, item.title, item.task.into(), item.points));
    }

    // Verify items concurrently (bounded); results come back in item order.
    let gate = Arc::new(Semaphore::new(EXAM_VERIFY_PARALLELISM));
    let mut set = tokio::task::JoinSet::new();
    for (i, (_, _, task, _)) in parsed.iter().enumerate() {
        let (task, gate, shared) = (task.clone(), gate.clone(), shared.clone());
        set.spawn(async move {
            let _permit = gate.acquire_owned().await;
            let v = verify::verify_task(&task, &[], &shared.solvers, shared.author, &shared.verify)
                .await;
            (i, v)
        });
    }
    let mut results: Vec<Option<Verification>> = vec![None; parsed.len()];
    while let Some(joined) = set.join_next().await {
        let (i, v) =
            joined.map_err(|e| ToolError::Internal(format!("verification task failed: {e}")))?;
        results[i] = Some(v);
    }

    let mut report = Vec::new();
    let mut any_failed = false;
    let mut verified = Vec::new();
    for (i, ((concept, title, task, points), v)) in parsed.into_iter().zip(results).enumerate() {
        let Some(v) = v else {
            return Err(ToolError::Internal(format!("item {i} was not verified")));
        };
        let (rows, failed) = check_lines(&v);
        if matches!(v, Verification::Passed { .. }) {
            report.push(json!({ "index": i, "title": title, "status": "accepted" }));
            verified.push(ExamItem {
                concept,
                title,
                task,
                points,
                verification: v,
            });
        } else {
            any_failed = true;
            let reason = match &v {
                Verification::Failed { reason, .. } => reason.clone(),
                Verification::Passed { .. } => String::new(),
            };
            shared.append(EventBody::ExerciseRejected { concept, reason })?;
            shared.ui(ToUi::Rejected {
                what: format!("exam item {i} \"{title}\""),
                reason: ui_reason(&failed),
            })?;
            let (check, detail) = failed.unwrap_or_else(|| ("unknown".into(), String::new()));
            report.push(json!({ "index": i, "title": title, "status": "rejected", "failed_check": check, "detail": detail, "checks": rows }));
        }
    }
    if any_failed {
        let rendered = serde_json::to_string_pretty(&report).unwrap_or_default();
        return user(format!(
            "The exam was not created because some items failed verification; nothing was saved. Fix only the rejected items (accepted ones are fine) and call create_exam again with all items.\n{rendered}"
        ));
    }

    let exam = Exam {
        id: ExamId::new(),
        course: course.id,
        title: a.title,
        items: verified,
        time_limit_minutes: a.time_limit_minutes,
        created_at: OffsetDateTime::now_utc(),
    };
    let root = shared.workspaces.join(exam.id.to_string());
    for (i, item) in exam.items.iter().enumerate() {
        write_workspace(shared.exam_item_dir(exam.id, i), starter_files(&item.task)).await?;
    }
    shared.append(EventBody::ExamCreated {
        exam: Box::new(exam.clone()),
    })?;
    shared.ui(ToUi::ExamReady {
        exam: exam.id,
        workspace: root,
    })?;
    Ok(json!({
        "status": "accepted",
        "exam_id": exam.id,
        "items": report,
        "message": "The exam passed verification and is ready. Item indexes are 0-based. Wait for the learner's submissions.",
    }))
}

// ───────────────────────── reading the learner's work ─────────────────────────

pub(crate) async fn read_workspace(shared: &Shared, a: ReadWorkspaceArgs) -> ToolResult {
    let (target, dir) = match (&a.exercise_id, &a.exam_id, a.index) {
        (Some(id), None, None) => {
            let id = exercise_id(id)?;
            if shared.store.exercise(id).is_none() {
                return user(format!("no exercise has exercise_id {id}"));
            }
            (AttemptTarget::Exercise { id }, shared.exercise_dir(id))
        }
        (None, Some(exam), Some(index)) => {
            let exam = exam_id(exam)?;
            let Some(e) = shared.store.exam(exam) else {
                return user(format!("no exam has exam_id {exam}"));
            };
            if index >= e.items.len() {
                return user(format!(
                    "exam {exam} has {} item(s); `index` is 0-based",
                    e.items.len()
                ));
            }
            (
                AttemptTarget::ExamItem { exam, index },
                shared.exam_item_dir(exam, index),
            )
        }
        _ => return user("pass either `exercise_id`, or both `exam_id` and `index`"),
    };
    let snap = tokio::task::spawn_blocking(move || workspace::snapshot(&dir))
        .await
        .map_err(|e| ToolError::Internal(format!("snapshot task failed: {e}")))??;
    let pending = shared.pending(&target);
    let files: Vec<Value> = snap
        .files
        .iter()
        .map(|f| json!({ "path": f.path, "content": f.content }))
        .collect();
    Ok(json!({
        "files": files,
        "notes": snap.notes,
        "pending_submission": pending.map(|p| json!({
            "submitted_at": fmt_time(p.submitted_at),
            "hints_used": p.hints_used,
            "tests": p.tests.as_ref().map(test_json),
        })),
    }))
}

// ───────────────────────── misconceptions ─────────────────────────

fn clean_misconception(s: &str) -> Result<String, ToolError> {
    let t = s.trim();
    if t.is_empty() {
        return user("`misconception` must not be empty");
    }
    if t.chars().count() > MAX_MISCONCEPTION_CHARS {
        return user(format!(
            "`misconception` must be at most {MAX_MISCONCEPTION_CHARS} characters; state it briefly"
        ));
    }
    Ok(t.to_string())
}

pub(crate) fn record_misconception(shared: &Shared, a: MisconceptionArgs) -> ToolResult {
    let (_, concept) = concept_by_id(shared, &a.concept_id)?;
    let text = clean_misconception(&a.misconception)?;
    if shared
        .store
        .open_misconceptions(concept.id)
        .iter()
        .any(|m| m.eq_ignore_ascii_case(&text))
    {
        return Ok(json!({ "status": "already_open" }));
    }
    shared.append(EventBody::MisconceptionRecorded {
        concept: concept.id,
        misconception: text,
    })?;
    Ok(json!({ "status": "recorded" }))
}

pub(crate) fn resolve_misconception(shared: &Shared, a: MisconceptionArgs) -> ToolResult {
    let (_, concept) = concept_by_id(shared, &a.concept_id)?;
    let text = clean_misconception(&a.misconception)?;
    let open = shared.store.open_misconceptions(concept.id);
    let Some(exact) = open.iter().find(|m| m.eq_ignore_ascii_case(&text)) else {
        return user(format!(
            "that misconception is not open for this concept. Open now: {open:?}"
        ));
    };
    shared.append(EventBody::MisconceptionResolved {
        concept: concept.id,
        misconception: exact.clone(),
    })?;
    Ok(json!({ "status": "resolved" }))
}

// ───────────────────────── grading ─────────────────────────

pub(crate) fn grade_submission(shared: &Shared, a: GradeSubmissionArgs) -> ToolResult {
    let target = a.target.parse()?;
    let Some(pending) = shared.pending(&target) else {
        return user(
            "there is no pending submission for that target. The learner has not submitted it (or it was already graded). Wait for the shell to report a submission before grading.",
        );
    };
    let judgement: contracts::RubricJudgement = a.judgement.into();
    if !(0.0..=1.0).contains(&judgement.confidence) {
        return user("`confidence` must be a number between 0 and 1");
    }

    let tests_pass = pending
        .tests
        .as_ref()
        .is_some_and(|t| t.failed == 0 && !t.timed_out && t.passed > 0);
    // Rubric verdicts only matter when they can change the outcome: for code, once tests pass.
    let rubric_in_play = if pending.is_code {
        tests_pass && pending.rubric.is_some()
    } else {
        true
    };
    if rubric_in_play && let Some(rubric) = &pending.rubric {
        let given: HashSet<&str> = judgement
            .judgements
            .iter()
            .map(|j| j.criterion.as_str())
            .collect();
        let expected: HashSet<&str> = rubric.criteria.iter().map(|c| c.id.as_str()).collect();
        let mut missing: Vec<&str> = expected.difference(&given).copied().collect();
        let mut unknown: Vec<&str> = given.difference(&expected).copied().collect();
        missing.sort_unstable();
        unknown.sort_unstable();
        if !missing.is_empty() || !unknown.is_empty() {
            return user(format!(
                "judgement does not match the rubric. Missing criteria: {missing:?}. Unknown criteria: {unknown:?}. Judge every criterion id exactly once and call grade_submission again."
            ));
        }
    }

    let outcome = match (&pending.tests, pending.is_code) {
        (Some(tests), true) => engine::grade_code(
            tests,
            pending.rubric.as_ref(),
            Some(&judgement),
            pending.mode,
        ),
        _ => match &pending.rubric {
            Some(r) => engine::grade_from_rubric(r, &judgement, pending.mode),
            None => Outcome::InsufficientEvidence,
        },
    };

    let attempt = Attempt {
        id: AttemptId::new(),
        target: target.clone(),
        concept: pending.concept,
        mode: pending.mode,
        submitted_at: pending.submitted_at,
        hints_used: pending.hints_used,
        tests: pending.tests.clone(),
        judgement: Some(judgement.clone()),
        outcome,
    };
    shared.append(EventBody::AttemptGraded {
        attempt: Box::new(attempt.clone()),
    })?;
    if let Some(m) = &judgement.misconception {
        let m: String = m.chars().take(MAX_MISCONCEPTION_CHARS).collect();
        shared.append(EventBody::MisconceptionRecorded {
            concept: pending.concept,
            misconception: m,
        })?;
    }
    // The `AttemptGraded` event above cleared the pending submission.
    shared.ui(ToUi::Graded {
        attempt: attempt.id,
    })?;

    let course_id = shared
        .store
        .course_of_concept(pending.concept)
        .ok_or_else(|| ToolError::Internal("graded concept has no course".into()))?;
    let course = shared
        .store
        .course(course_id)
        .map_err(|e| ToolError::Internal(e.to_string()))?
        .ok_or_else(|| ToolError::Internal("course vanished".into()))?;
    let state = shared
        .store
        .learner_state(course_id)
        .map_err(|e| ToolError::Internal(e.to_string()))?;
    let concept_state = state.concepts.iter().find(|s| s.concept == pending.concept);
    Ok(json!({
        "attempt_id": attempt.id,
        "outcome": outcome,
        "grading_mode": match pending.mode { GradingMode::Learning => "learning", GradingMode::Exam => "exam" },
        "tests": pending.tests.as_ref().map(|t| json!({ "passed": t.passed, "failed": t.failed, "timed_out": t.timed_out })),
        "concept": concept_state.map(state_json),
        "mastered_or_proficient": concept_state.is_some_and(|s| matches!(s.state, MasteryState::Proficient | MasteryState::Mastered)),
        "note": "The outcome was computed by the engine from the tests and your verdicts. Mastery is owned by code.",
        "next": next_step(shared, &course)?,
    }))
}

// ───────────────────────── talking to the learner ─────────────────────────

pub(crate) async fn ask_learner(shared: &Shared, a: AskLearnerArgs) -> ToolResult {
    if a.question.trim().is_empty() {
        return user("`question` must not be empty");
    }
    let (tx, rx) = oneshot::channel();
    shared.ui(ToUi::Ask {
        question: a.question,
        options: a.options,
        reply: tx,
    })?;
    // No timeout: the learner may take as long as they like.
    match rx.await {
        Ok(answer) => Ok(json!({ "answer": answer })),
        Err(_) => user(
            "the learner closed the question without answering. Carry on without it, or ask again later.",
        ),
    }
}

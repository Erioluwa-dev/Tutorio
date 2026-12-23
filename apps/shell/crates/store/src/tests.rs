// Tests may `expect`: a failure message is the point.
#![allow(clippy::expect_used)]

use contracts::*;
use time::{Duration, OffsetDateTime};

use crate::Store;

fn now() -> OffsetDateTime {
    OffsetDateTime::now_utc()
}

fn course(n: usize) -> Course {
    let mut concepts: Vec<Concept> = Vec::new();
    for i in 0..n {
        concepts.push(Concept {
            id: ConceptId::new(),
            title: format!("concept {i}"),
            description: String::new(),
            prerequisites: concepts.last().map(|c| vec![c.id]).unwrap_or_default(),
            misconceptions: vec![],
        });
    }
    Course {
        id: CourseId::new(),
        request: CourseRequest {
            topic: "rust".into(),
            goal: "learn".into(),
            level: Level::Beginner,
        },
        title: "Course".into(),
        summary: "s".into(),
        concepts,
        created_at: now(),
        author: "test".into(),
    }
}

fn lesson(concept: ConceptId, reteach_of: Option<&str>) -> Lesson {
    Lesson {
        id: LessonId::new(),
        concept,
        title: "lesson".into(),
        body_markdown: "body".into(),
        reteach_of: reteach_of.map(String::from),
        created_at: now(),
    }
}

fn exercise(concept: ConceptId, role: ExerciseRole) -> Exercise {
    Exercise {
        id: ExerciseId::new(),
        concept,
        role,
        title: "ex".into(),
        task: Task::Written(WrittenTask {
            prompt_markdown: "why?".into(),
            rubric: Rubric {
                criteria: vec![RubricCriterion {
                    id: "a".into(),
                    description: "d".into(),
                    essential: true,
                }],
            },
        }),
        hints: vec![],
        verification: Verification::Passed { checks: vec![] },
        created_at: now(),
    }
}

fn attempt(
    target: AttemptTarget,
    concept: ConceptId,
    outcome: Outcome,
    at: OffsetDateTime,
) -> Attempt {
    Attempt {
        id: AttemptId::new(),
        target,
        concept,
        mode: GradingMode::Learning,
        submitted_at: at,
        hints_used: 0,
        tests: None,
        judgement: None,
        outcome,
    }
}

fn setup(store: &Store, n: usize) -> Course {
    let c = course(n);
    store
        .append(EventBody::CourseCreated {
            course: Box::new(c.clone()),
        })
        .expect("append course");
    c
}

#[test]
fn append_and_read_back_through_the_view() {
    let store = Store::open_in_memory().expect("open");
    let c = setup(&store, 2);
    assert_eq!(store.courses().expect("courses"), vec![c.clone()]);
    assert_eq!(store.course(c.id).expect("course"), Some(c.clone()));
    assert_eq!(store.course(CourseId::new()).expect("course"), None);

    let l = lesson(c.concepts[0].id, None);
    store
        .append(EventBody::LessonWritten {
            lesson: Box::new(l.clone()),
        })
        .expect("lesson");
    assert_eq!(store.lessons(c.concepts[0].id).expect("lessons"), vec![l]);
    assert!(store.lessons(c.concepts[1].id).expect("lessons").is_empty());
    assert_eq!(store.course_of_concept(c.concepts[1].id), Some(c.id));
    assert_eq!(store.events().expect("events").len(), 2);
}

#[test]
fn unknown_course_is_not_found() {
    let store = Store::open_in_memory().expect("open");
    assert!(matches!(
        store.learner_state(CourseId::new()),
        Err(ContractError::NotFound(_))
    ));
    assert!(matches!(
        store.next_action(CourseId::new()),
        Err(ContractError::NotFound(_))
    ));
}

#[test]
fn state_is_rebuilt_identically_after_reopen() {
    let dir = tempfile::tempdir().expect("tempdir");
    let path = dir.path().join("nested").join("tutorio.db");
    let t = now();
    let (course_id, state_before, action_before) = {
        let store = Store::open(&path).expect("open");
        let c = setup(&store, 2);
        let c0 = c.concepts[0].id;
        store
            .append(EventBody::LessonWritten {
                lesson: Box::new(lesson(c0, None)),
            })
            .expect("lesson");
        let ex = exercise(c0, ExerciseRole::Practice);
        let tr = exercise(c0, ExerciseRole::Transfer);
        for e in [&ex, &tr] {
            store
                .append(EventBody::ExerciseCreated {
                    exercise: Box::new(e.clone()),
                })
                .expect("ex");
        }
        store
            .append(EventBody::HintShown {
                exercise: ex.id,
                level: 2,
            })
            .expect("hint");
        store
            .append(EventBody::AttemptGraded {
                attempt: Box::new(attempt(
                    AttemptTarget::Exercise { id: ex.id },
                    c0,
                    Outcome::Correct,
                    t - Duration::hours(2),
                )),
            })
            .expect("a1");
        store
            .append(EventBody::AttemptGraded {
                attempt: Box::new(attempt(
                    AttemptTarget::Exercise { id: tr.id },
                    c0,
                    Outcome::Correct,
                    t - Duration::hours(1),
                )),
            })
            .expect("a2");
        store
            .append(EventBody::MisconceptionRecorded {
                concept: c0,
                misconception: "aliasing".into(),
            })
            .expect("m");
        (
            c.id,
            store.learner_state_at(c.id, t).expect("state"),
            store.next_action_at(c.id, t).expect("next"),
        )
    };

    let store = Store::open(&path).expect("reopen");
    assert_eq!(
        store.learner_state_at(course_id, t).expect("state"),
        state_before
    );
    assert_eq!(
        store.next_action_at(course_id, t).expect("next"),
        action_before
    );
    assert_eq!(state_before.concepts[0].state, MasteryState::Proficient);
    assert_eq!(
        state_before.concepts[0].open_misconceptions,
        vec!["aliasing".to_string()]
    );
    assert_eq!(store.events().expect("events").len(), 8);
    // Appending after reopen still works and orders after the old events.
    store
        .append(EventBody::MisconceptionResolved {
            concept: state_before.concepts[0].concept,
            misconception: "Aliasing ".into(),
        })
        .expect("resolve");
    let after = store.learner_state_at(course_id, t).expect("state");
    assert!(after.concepts[0].open_misconceptions.is_empty());
}

#[test]
fn next_action_follows_the_learning_path() {
    let store = Store::open_in_memory().expect("open");
    let c = setup(&store, 2);
    let (c0, c1) = (c.concepts[0].id, c.concepts[1].id);
    let t = now();

    assert_eq!(
        store.next_action(c.id).expect("next"),
        NextAction::Teach { concept: c0 }
    );
    store
        .append(EventBody::LessonWritten {
            lesson: Box::new(lesson(c0, None)),
        })
        .expect("lesson");
    assert_eq!(
        store.next_action(c.id).expect("next"),
        NextAction::Practice { concept: c0 }
    );

    let ex = exercise(c0, ExerciseRole::Practice);
    store
        .append(EventBody::ExerciseCreated {
            exercise: Box::new(ex.clone()),
        })
        .expect("ex");
    store
        .append(EventBody::AttemptGraded {
            attempt: Box::new(attempt(
                AttemptTarget::Exercise { id: ex.id },
                c0,
                Outcome::Correct,
                t - Duration::minutes(5),
            )),
        })
        .expect("a");
    // Developing, no transfer yet.
    assert_eq!(
        store.next_action(c.id).expect("next"),
        NextAction::Transfer { concept: c0 }
    );

    let tr = exercise(c0, ExerciseRole::Transfer);
    store
        .append(EventBody::ExerciseCreated {
            exercise: Box::new(tr.clone()),
        })
        .expect("tr");
    store
        .append(EventBody::AttemptGraded {
            attempt: Box::new(attempt(
                AttemptTarget::Exercise { id: tr.id },
                c0,
                Outcome::Correct,
                t - Duration::minutes(1),
            )),
        })
        .expect("a");
    assert_eq!(
        store.next_action(c.id).expect("next"),
        NextAction::Teach { concept: c1 }
    );
}

#[test]
fn insufficient_evidence_does_not_move_mastery() {
    let store = Store::open_in_memory().expect("open");
    let c = setup(&store, 1);
    let c0 = c.concepts[0].id;
    store
        .append(EventBody::LessonWritten {
            lesson: Box::new(lesson(c0, None)),
        })
        .expect("lesson");
    let ex = exercise(c0, ExerciseRole::Practice);
    store
        .append(EventBody::ExerciseCreated {
            exercise: Box::new(ex.clone()),
        })
        .expect("ex");
    store
        .append(EventBody::AttemptGraded {
            attempt: Box::new(attempt(
                AttemptTarget::Exercise { id: ex.id },
                c0,
                Outcome::InsufficientEvidence,
                now(),
            )),
        })
        .expect("a");
    let state = store.learner_state(c.id).expect("state");
    assert_eq!(state.concepts[0].state, MasteryState::Introduced);
}

#[test]
fn reteach_is_requested_once_per_misconception() {
    let store = Store::open_in_memory().expect("open");
    let c = setup(&store, 1);
    let c0 = c.concepts[0].id;
    store
        .append(EventBody::LessonWritten {
            lesson: Box::new(lesson(c0, None)),
        })
        .expect("lesson");
    store
        .append(EventBody::MisconceptionRecorded {
            concept: c0,
            misconception: "mutates the input".into(),
        })
        .expect("m");
    assert_eq!(
        store.next_action(c.id).expect("next"),
        NextAction::Reteach {
            concept: c0,
            misconception: "mutates the input".into()
        }
    );
    // Recording the same text again does not duplicate it.
    store
        .append(EventBody::MisconceptionRecorded {
            concept: c0,
            misconception: "Mutates the input".into(),
        })
        .expect("m");
    assert_eq!(store.open_misconceptions(c0).len(), 1);
    // A re-teach lesson addresses it even before the agent resolves it.
    store
        .append(EventBody::LessonWritten {
            lesson: Box::new(lesson(c0, Some("mutates the input"))),
        })
        .expect("lesson");
    assert_eq!(
        store.next_action(c.id).expect("next"),
        NextAction::Practice { concept: c0 }
    );
    assert_eq!(store.open_misconceptions(c0).len(), 1);
}

#[test]
fn hints_track_the_highest_level() {
    let store = Store::open_in_memory().expect("open");
    let id = ExerciseId::new();
    assert_eq!(store.hints_shown(id), 0);
    store
        .append(EventBody::HintShown {
            exercise: id,
            level: 2,
        })
        .expect("h");
    store
        .append(EventBody::HintShown {
            exercise: id,
            level: 1,
        })
        .expect("h");
    assert_eq!(store.hints_shown(id), 2);
}

#[test]
fn exam_is_next_when_proficient_and_complete_after_passing() {
    let store = Store::open_in_memory().expect("open");
    let c = setup(&store, 1);
    let c0 = c.concepts[0].id;
    let t = now();
    store
        .append(EventBody::LessonWritten {
            lesson: Box::new(lesson(c0, None)),
        })
        .expect("lesson");
    let ex = exercise(c0, ExerciseRole::Practice);
    let tr = exercise(c0, ExerciseRole::Transfer);
    for e in [&ex, &tr] {
        store
            .append(EventBody::ExerciseCreated {
                exercise: Box::new(e.clone()),
            })
            .expect("ex");
    }
    for (e, minutes) in [(&ex, 10), (&tr, 5)] {
        store
            .append(EventBody::AttemptGraded {
                attempt: Box::new(attempt(
                    AttemptTarget::Exercise { id: e.id },
                    c0,
                    Outcome::Correct,
                    t - Duration::minutes(minutes),
                )),
            })
            .expect("a");
    }
    assert_eq!(
        store.next_action(c.id).expect("next"),
        NextAction::Exam { course: c.id }
    );

    let exam = Exam {
        id: ExamId::new(),
        course: c.id,
        title: "final".into(),
        items: vec![ExamItem {
            concept: c0,
            title: "q".into(),
            task: ex.task.clone(),
            points: 10,
            verification: Verification::Passed { checks: vec![] },
        }],
        time_limit_minutes: None,
        created_at: t,
    };
    store
        .append(EventBody::ExamCreated {
            exam: Box::new(exam.clone()),
        })
        .expect("exam");
    assert_eq!(store.exams(c.id).expect("exams").len(), 1);
    assert_eq!(
        store.next_action(c.id).expect("next"),
        NextAction::Exam { course: c.id }
    );
    store
        .append(EventBody::AttemptGraded {
            attempt: Box::new(attempt(
                AttemptTarget::ExamItem {
                    exam: exam.id,
                    index: 0,
                },
                c0,
                Outcome::Correct,
                t,
            )),
        })
        .expect("a");
    assert_eq!(store.next_action(c.id).expect("next"), NextAction::Complete);
}

#[test]
fn corrupt_row_is_reported_not_skipped() {
    let dir = tempfile::tempdir().expect("tempdir");
    let path = dir.path().join("t.db");
    {
        let store = Store::open(&path).expect("open");
        setup(&store, 1);
    }
    {
        let conn = rusqlite::Connection::open(&path).expect("raw");
        conn.execute(
            "INSERT INTO events (id, at, body) VALUES ('not-a-uuid', '2026-01-01T00:00:00Z', '{}')",
            [],
        )
        .expect("insert");
    }
    let err = Store::open(&path)
        .err()
        .map(|e| e.to_string())
        .unwrap_or_default();
    assert!(err.contains("not-a-uuid"), "{err}");
}

#[test]
fn concurrent_appends_are_all_kept() {
    let dir = tempfile::tempdir().expect("tempdir");
    let store = std::sync::Arc::new(Store::open(dir.path().join("t.db")).expect("open"));
    let c = setup(&store, 1);
    let handles: Vec<_> = (0..8)
        .map(|i| {
            let store = store.clone();
            let concept = c.concepts[0].id;
            std::thread::spawn(move || {
                for j in 0..10 {
                    store
                        .append(EventBody::MisconceptionRecorded {
                            concept,
                            misconception: format!("m{i}-{j}"),
                        })
                        .expect("append");
                }
            })
        })
        .collect();
    for h in handles {
        h.join().expect("thread");
    }
    assert_eq!(store.open_misconceptions(c.concepts[0].id).len(), 80);
    assert_eq!(store.events().expect("events").len(), 81);
}

#[test]
fn default_data_dir_ends_in_app_name() {
    if let Some(d) = crate::default_data_dir() {
        assert!(d.ends_with("tutorio-shell"));
    }
}

fn submission(target: AttemptTarget, concept: ConceptId, at: OffsetDateTime) -> Submission {
    Submission {
        target,
        concept,
        rubric: None,
        is_code: true,
        mode: GradingMode::Learning,
        hints_used: 1,
        tests: Some(TestRun {
            passed: 2,
            failed: 0,
            timed_out: false,
            output: "ok".into(),
        }),
        submitted_at: at,
    }
}

#[test]
fn pending_submissions_survive_reopen_until_graded() {
    let dir = tempfile::tempdir().expect("tempdir");
    let path = dir.path().join("tutorio.db");
    let t = now();
    let (c0, first, second) = {
        let store = Store::open(&path).expect("open");
        let c = setup(&store, 1);
        let c0 = c.concepts[0].id;
        let ex1 = exercise(c0, ExerciseRole::Practice);
        let ex2 = exercise(c0, ExerciseRole::Practice);
        for ex in [&ex1, &ex2] {
            store
                .append(EventBody::ExerciseCreated {
                    exercise: Box::new(ex.clone()),
                })
                .expect("exercise");
        }
        let first = AttemptTarget::Exercise { id: ex1.id };
        let second = AttemptTarget::Exercise { id: ex2.id };
        // A resubmission before grading replaces the earlier one for the same target.
        for s in [
            submission(first.clone(), c0, t - Duration::minutes(5)),
            submission(second.clone(), c0, t - Duration::minutes(3)),
            submission(first.clone(), c0, t - Duration::minutes(1)),
        ] {
            store
                .append(EventBody::SubmissionMade {
                    submission: Box::new(s),
                })
                .expect("submit");
        }
        assert_eq!(store.pending_submissions().len(), 2);
        (c0, first, second)
    };

    let store = Store::open(&path).expect("reopen");
    let pending = store.pending_submissions();
    assert_eq!(
        pending.iter().map(|p| p.target.clone()).collect::<Vec<_>>(),
        vec![second.clone(), first.clone()],
        "oldest first"
    );
    let p = store.pending_submission(&first).expect("first is pending");
    assert_eq!(p.submitted_at, t - Duration::minutes(1));
    assert_eq!(p.hints_used, 1);
    assert_eq!(p.tests.as_ref().map(|r| r.passed), Some(2));

    store
        .append(EventBody::AttemptGraded {
            attempt: Box::new(attempt(first.clone(), c0, Outcome::Correct, t)),
        })
        .expect("grade");
    assert!(store.pending_submission(&first).is_none());
    drop(store);

    let store = Store::open(&path).expect("reopen again");
    assert!(
        store.pending_submission(&first).is_none(),
        "grading clears it"
    );
    assert!(store.pending_submission(&second).is_some());
}

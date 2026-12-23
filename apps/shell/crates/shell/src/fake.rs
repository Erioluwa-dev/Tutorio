//! In-memory stand-in for the engine side (store, engine, tool server). It lets the TUI run
//! without a tool server in UI tests. Test-only: Demo runs on the real tool server.
//!
//! The mastery rules here are a toy (one correct practice, then one correct transfer). The real
//! rules live in the engine crate; nothing in the shell depends on these.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard};

use contracts::{
    Attempt, CheckKind, CheckRecord, CodeTask, Concept, ConceptId, ConceptState, ContractError,
    Course, CourseId, CourseRequest, Exam, Exercise, ExerciseId, ExerciseRole, Language,
    LearnerState, LearnerView, Lesson, LessonId, MasteryState, NextAction, SourceFile, Task, ToUi,
    Verification,
};
use time::{Duration, OffsetDateTime};
use tokio::sync::mpsc::UnboundedSender;

#[derive(Default)]
struct Store {
    courses: Vec<Course>,
    lessons: Vec<Lesson>,
    exercises: Vec<Exercise>,
    attempts: Vec<Attempt>,
    mastery: HashMap<ConceptId, MasteryState>,
    review: HashMap<ConceptId, OffsetDateTime>,
    workspaces: HashMap<ExerciseId, PathBuf>,
}

#[derive(Default)]
pub struct FakeWorld {
    store: Mutex<Store>,
    to_ui: Mutex<Option<UnboundedSender<ToUi>>>,
    data_dir: Mutex<PathBuf>,
}

fn io<T>(what: &str, e: &std::sync::PoisonError<T>) -> ContractError {
    ContractError::Io(format!("{what}: {e}"))
}

const DEMO_CONCEPTS: [(&str, &str); 3] = [
    (
        "Defining functions",
        "Name a piece of behaviour so it can be reused.",
    ),
    (
        "Parameters and return values",
        "Pass data in and get a result out, without side effects.",
    ),
    (
        "Composing functions",
        "Build bigger behaviour by feeding one function's result into another.",
    ),
];

impl FakeWorld {
    pub fn new() -> Arc<Self> {
        Arc::new(Self::default())
    }

    fn store(&self) -> Result<MutexGuard<'_, Store>, ContractError> {
        self.store.lock().map_err(|e| io("store lock", &e))
    }

    pub fn attach(&self, data_dir: PathBuf, to_ui: UnboundedSender<ToUi>) {
        if let Ok(mut d) = self.data_dir.lock() {
            *d = data_dir;
        }
        if let Ok(mut t) = self.to_ui.lock() {
            *t = Some(to_ui);
        }
    }

    pub fn create_course(&self, req: CourseRequest) -> Result<Course, ContractError> {
        let concepts: Vec<Concept> = DEMO_CONCEPTS
            .iter()
            .map(|(t, d)| Concept {
                id: ConceptId::new(),
                title: (*t).to_string(),
                description: (*d).to_string(),
                prerequisites: vec![],
                misconceptions: vec!["Printing a value is the same as returning it".into()],
            })
            .collect();
        let mut concepts = concepts;
        for i in 1..concepts.len() {
            let prev = concepts[i - 1].id;
            concepts[i].prerequisites.push(prev);
        }
        let course = Course {
            id: CourseId::new(),
            title: format!("{} (demo)", req.topic.trim()),
            summary: format!("A canned walk-through for: {}", req.goal.trim()),
            request: req,
            concepts,
            created_at: OffsetDateTime::now_utc(),
            author: "demo".into(),
        };
        self.store()?.courses.push(course.clone());
        Ok(course)
    }

    fn state_of(st: &Store, c: ConceptId) -> MasteryState {
        st.mastery.get(&c).copied().unwrap_or(MasteryState::Unknown)
    }

    pub fn set_state(&self, c: ConceptId, s: MasteryState) -> Result<(), ContractError> {
        let mut st = self.store()?;
        st.mastery.insert(c, s);
        if matches!(s, MasteryState::Proficient | MasteryState::Mastered) {
            st.review
                .insert(c, OffsetDateTime::now_utc() + Duration::days(21));
        }
        Ok(())
    }

    pub fn write_lesson(&self, concept: ConceptId) -> Result<Lesson, ContractError> {
        let mut st = self.store()?;
        let title = st
            .courses
            .iter()
            .flat_map(|c| c.concepts.iter())
            .find(|c| c.id == concept)
            .map(|c| c.title.clone())
            .ok_or_else(|| ContractError::NotFound(format!("concept {concept}")))?;
        let body = format!(
            "# {title}\n\nA **function** gives a name to a piece of behaviour. You *define* it once and *call* it wherever you need it.\n\n## Example\n\n```python\ndef add(a, b):\n    return a + b\n\nprint(add(2, 3))  # 5\n```\n\n## What to notice\n\n- `a` and `b` are **parameters**: names for the inputs.\n- `return` hands a value back to the caller; `print` only shows it.\n- A function that returns nothing gives back `None`.\n\n> Common mix-up: printing a value is not the same as returning it.\n\n1. Read the example.\n2. Predict the output before running it.\n3. Change the arguments and predict again.\n"
        );
        let lesson = Lesson {
            id: LessonId::new(),
            concept,
            title,
            body_markdown: body,
            reteach_of: None,
            created_at: OffsetDateTime::now_utc(),
        };
        st.lessons.push(lesson.clone());
        Ok(lesson)
    }

    /// Create an exercise and write its starter files under the data dir.
    pub fn create_exercise(
        &self,
        concept: ConceptId,
        role: ExerciseRole,
    ) -> Result<(Exercise, PathBuf), ContractError> {
        let data_dir = self
            .data_dir
            .lock()
            .map_err(|e| io("data dir", &e))?
            .clone();
        let id = ExerciseId::new();
        let workspace = data_dir.join("workspaces").join(id.to_string());
        let starter = "def add(a, b):\n    # TODO: return the sum of a and b\n    raise NotImplementedError\n";
        std::fs::create_dir_all(&workspace)
            .map_err(|e| ContractError::Io(format!("{}: {e}", workspace.display())))?;
        std::fs::write(workspace.join("solution.py"), starter)
            .map_err(|e| ContractError::Io(format!("write starter: {e}")))?;
        let ok = |check, detail: &str| CheckRecord {
            check,
            ok: true,
            detail: detail.into(),
        };
        let exercise = Exercise {
            id,
            concept,
            role,
            title: if role == ExerciseRole::Transfer { "Add in a new setting".into() } else { "Write add()".into() },
            task: Task::Code(CodeTask {
                language: Language::Python,
                prompt_markdown: "## Write `add`\n\nOpen `solution.py` and finish `add(a, b)` so it **returns** the sum of its arguments.\n\n- Do not print the result; return it.\n- Keep it to one line.\n\n```python\nadd(2, 3)  # -> 5\n```\n".into(),
                starter: vec![SourceFile { path: "solution.py".into(), content: starter.into() }],
                reference: vec![],
                hidden_tests: vec![],
                rubric: None,
            }),
            hints: vec![
                "What should the function hand back to its caller?".into(),
                "Use the `return` keyword rather than `print`.".into(),
                "The body is a single expression using the `+` operator on the two parameters.".into(),
            ],
            verification: Verification::Passed {
                checks: vec![ok(CheckKind::Structure, "demo"), ok(CheckKind::ReferencePasses, "demo"), ok(CheckKind::StarterFails, "demo")],
            },
            created_at: OffsetDateTime::now_utc(),
        };
        let mut st = self.store()?;
        st.exercises.push(exercise.clone());
        st.workspaces.insert(id, workspace.clone());
        Ok((exercise, workspace))
    }
}

impl LearnerView for FakeWorld {
    fn courses(&self) -> Result<Vec<Course>, ContractError> {
        Ok(self.store()?.courses.clone())
    }

    fn course(&self, id: CourseId) -> Result<Option<Course>, ContractError> {
        Ok(self.store()?.courses.iter().find(|c| c.id == id).cloned())
    }

    fn learner_state(&self, id: CourseId) -> Result<LearnerState, ContractError> {
        let st = self.store()?;
        let course = st
            .courses
            .iter()
            .find(|c| c.id == id)
            .ok_or_else(|| ContractError::NotFound(format!("course {id}")))?;
        let concepts = course
            .concepts
            .iter()
            .map(|c| {
                let state = Self::state_of(&st, c.id);
                let evidence = match state {
                    MasteryState::Unknown => "not started".to_string(),
                    MasteryState::Introduced => "lesson read, no practice yet".to_string(),
                    MasteryState::Developing => {
                        "1 correct practice, transfer not yet tried".to_string()
                    }
                    MasteryState::Proficient => "correct practice and transfer".to_string(),
                    MasteryState::Mastered => "independent correct answer after a week".to_string(),
                    MasteryState::Regressed => "was correct, then missed a review".to_string(),
                };
                ConceptState {
                    concept: c.id,
                    state,
                    next_review_at: st.review.get(&c.id).copied(),
                    open_misconceptions: vec![],
                    evidence,
                }
            })
            .collect();
        Ok(LearnerState {
            course: id,
            concepts,
        })
    }

    fn next_action(&self, id: CourseId) -> Result<NextAction, ContractError> {
        let st = self.store()?;
        let course = st
            .courses
            .iter()
            .find(|c| c.id == id)
            .ok_or_else(|| ContractError::NotFound(format!("course {id}")))?;
        for c in &course.concepts {
            match Self::state_of(&st, c.id) {
                MasteryState::Unknown | MasteryState::Regressed => {
                    return Ok(NextAction::Teach { concept: c.id });
                }
                MasteryState::Introduced => return Ok(NextAction::Practice { concept: c.id }),
                MasteryState::Developing => return Ok(NextAction::Transfer { concept: c.id }),
                MasteryState::Proficient | MasteryState::Mastered => {}
            }
        }
        Ok(NextAction::Complete)
    }

    fn lessons(&self, concept: ConceptId) -> Result<Vec<Lesson>, ContractError> {
        Ok(self
            .store()?
            .lessons
            .iter()
            .filter(|l| l.concept == concept)
            .cloned()
            .collect())
    }

    fn exercises(&self, concept: ConceptId) -> Result<Vec<Exercise>, ContractError> {
        Ok(self
            .store()?
            .exercises
            .iter()
            .filter(|e| e.concept == concept)
            .cloned()
            .collect())
    }

    fn exams(&self, _course: CourseId) -> Result<Vec<Exam>, ContractError> {
        Ok(vec![])
    }

    fn attempts(&self, concept: ConceptId) -> Result<Vec<Attempt>, ContractError> {
        Ok(self
            .store()?
            .attempts
            .iter()
            .filter(|a| a.concept == concept)
            .cloned()
            .collect())
    }
}

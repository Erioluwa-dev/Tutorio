//! In-memory stand-in for the engine side (store, engine, tool server). It lets the TUI run
//! end to end before the real backend exists and backs the Demo agent.
//!
//! The mastery rules here are a toy (one correct practice, then one correct transfer). The real
//! rules live in the engine crate; nothing in the shell depends on these.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard};

use contracts::{
    AgentDriver, Attempt, AttemptId, AttemptTarget, BoxFuture, CheckKind, CheckRecord, CodeTask,
    Concept, ConceptId, ConceptState, ContractError, Course, CourseId, CourseRequest,
    CriterionJudgement, CriterionVerdict, Exam, Exercise, ExerciseId, ExerciseRole, FromUi,
    GradingMode, Language, LearnerState, LearnerView, Lesson, LessonId, MasteryState, McpEndpoint,
    NextAction, Outcome, RubricJudgement, SourceFile, Task, TestRun, ToUi, Verification,
};
use time::{Duration, OffsetDateTime};
use tokio::sync::mpsc::{UnboundedSender, unbounded_channel};

use crate::backend::{Backend, ToolServer, ToolServerConfig};
use crate::demo::DemoDriver;

#[derive(Default)]
struct Store {
    courses: Vec<Course>,
    lessons: Vec<Lesson>,
    exercises: Vec<Exercise>,
    attempts: Vec<Attempt>,
    mastery: HashMap<ConceptId, MasteryState>,
    review: HashMap<ConceptId, OffsetDateTime>,
    workspaces: HashMap<ExerciseId, PathBuf>,
    hints_shown: HashMap<ExerciseId, u8>,
    last_submission: Option<(AttemptTarget, TestRun)>,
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

    pub fn to_ui(&self) -> Option<UnboundedSender<ToUi>> {
        self.to_ui.lock().ok().and_then(|t| t.clone())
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

    /// "Run the hidden tests": a toy check of the learner's file. The real runner is in `verify`.
    pub fn run_tests(&self, target: &AttemptTarget) -> Result<Option<TestRun>, ContractError> {
        let AttemptTarget::Exercise { id } = target else {
            return Ok(None);
        };
        let ws = self
            .store()?
            .workspaces
            .get(id)
            .cloned()
            .ok_or_else(|| ContractError::NotFound(format!("workspace for {id}")))?;
        let code = std::fs::read_to_string(ws.join("solution.py"))
            .map_err(|e| ContractError::Io(format!("read solution: {e}")))?;
        let solved =
            code.contains("return") && code.contains('+') && !code.contains("NotImplementedError");
        let run = if solved {
            TestRun {
                passed: 3,
                failed: 0,
                timed_out: false,
                output: "3 passed".into(),
            }
        } else {
            TestRun {
                passed: 0,
                failed: 3,
                timed_out: false,
                output: "3 failed: add() is not finished".into(),
            }
        };
        self.store()?.last_submission = Some((target.clone(), run.clone()));
        Ok(Some(run))
    }

    /// Grade the most recent submission from its test run and update mastery.
    pub fn grade_last(&self) -> Result<Attempt, ContractError> {
        let mut st = self.store()?;
        let (target, run) = st
            .last_submission
            .take()
            .ok_or_else(|| ContractError::Invalid("nothing was submitted".into()))?;
        let AttemptTarget::Exercise { id } = &target else {
            return Err(ContractError::Invalid("demo grades exercises only".into()));
        };
        let ex = st
            .exercises
            .iter()
            .find(|e| e.id == *id)
            .cloned()
            .ok_or_else(|| ContractError::NotFound(format!("exercise {id}")))?;
        let pass = run.failed == 0 && run.passed > 0;
        let outcome = if pass {
            Outcome::Correct
        } else {
            Outcome::Incorrect
        };
        let hints = st.hints_shown.get(id).copied().unwrap_or(0);
        let attempt = Attempt {
            id: AttemptId::new(),
            target: target.clone(),
            concept: ex.concept,
            mode: GradingMode::Learning,
            submitted_at: OffsetDateTime::now_utc(),
            hints_used: hints,
            tests: Some(run),
            judgement: Some(RubricJudgement {
                judgements: vec![CriterionJudgement {
                    criterion: "returns the value".into(),
                    verdict: if pass {
                        CriterionVerdict::Met
                    } else {
                        CriterionVerdict::NotMet
                    },
                    evidence: if pass {
                        "`add` returns `a + b`".into()
                    } else {
                        "`add` still raises NotImplementedError".into()
                    },
                }],
                confidence: 0.9,
                feedback_markdown: if pass {
                    "**Nice.** `add` returns the sum instead of printing it, which is exactly the point of `return`.".into()
                } else {
                    "Not yet. `add` must **return** `a + b`. Re-read the lesson's example, then try again.".into()
                },
                misconception: (!pass)
                    .then(|| "Printing a value is the same as returning it".to_string()),
            }),
            outcome,
        };
        if pass {
            let next = match Self::state_of(&st, ex.concept) {
                MasteryState::Introduced | MasteryState::Unknown | MasteryState::Regressed => {
                    MasteryState::Developing
                }
                _ => MasteryState::Proficient,
            };
            st.mastery.insert(ex.concept, next);
            if next == MasteryState::Proficient {
                st.review
                    .insert(ex.concept, OffsetDateTime::now_utc() + Duration::days(21));
            }
        }
        st.attempts.push(attempt.clone());
        Ok(attempt)
    }

    /// Reveal the next hint for an exercise (weakest first).
    pub fn next_hint(&self, exercise: ExerciseId) -> Result<(u8, String), ContractError> {
        let mut st = self.store()?;
        let ex = st
            .exercises
            .iter()
            .find(|e| e.id == exercise)
            .cloned()
            .ok_or_else(|| ContractError::NotFound(format!("exercise {exercise}")))?;
        let shown = st.hints_shown.entry(exercise).or_insert(0);
        let level = (*shown + 1).min(u8::try_from(ex.hints.len()).unwrap_or(3));
        *shown = level;
        let text = ex
            .hints
            .get(usize::from(level) - 1)
            .cloned()
            .unwrap_or_default();
        Ok((level, text))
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

/// The fake tool server: answers `FromUi` the way the real one will (run tests, reveal hints).
pub struct FakeBackend {
    world: Arc<FakeWorld>,
    pace: Option<std::time::Duration>,
}

impl FakeBackend {
    pub fn new() -> Self {
        Self {
            world: FakeWorld::new(),
            pace: None,
        }
    }

    /// Delay between the demo tutor's streamed chunks (zero in tests).
    #[cfg(test)]
    pub fn with_pace(mut self, pace: std::time::Duration) -> Self {
        self.pace = Some(pace);
        self
    }
}

impl Default for FakeBackend {
    fn default() -> Self {
        Self::new()
    }
}

/// Handle one learner action against the fake world.
pub fn handle_from_ui(world: &FakeWorld, to_ui: &UnboundedSender<ToUi>, msg: FromUi) {
    let sent = match msg {
        FromUi::Submit { target } => match world.run_tests(&target) {
            Ok(tests) => to_ui.send(ToUi::Submitted { target, tests }),
            Err(e) => to_ui.send(ToUi::Rejected {
                what: "submission".into(),
                reason: e.to_string(),
            }),
        },
        FromUi::RequestHint { exercise } => match world.next_hint(exercise) {
            Ok((level, text)) => to_ui.send(ToUi::Hint {
                exercise,
                level,
                text,
            }),
            Err(e) => to_ui.send(ToUi::Rejected {
                what: "hint".into(),
                reason: e.to_string(),
            }),
        },
    };
    if sent.is_err() {
        // The UI receiver is gone: the app is shutting down.
    }
}

impl Backend for FakeBackend {
    fn start(
        &self,
        cfg: ToolServerConfig,
        to_ui: UnboundedSender<ToUi>,
    ) -> BoxFuture<'_, anyhow::Result<ToolServer>> {
        let world = Arc::clone(&self.world);
        Box::pin(async move {
            world.attach(cfg.data_dir, to_ui.clone());
            let (tx, mut rx) = unbounded_channel::<FromUi>();
            let w = Arc::clone(&world);
            tokio::spawn(async move {
                while let Some(m) = rx.recv().await {
                    handle_from_ui(&w, &to_ui, m);
                }
            });
            Ok(ToolServer {
                // Nothing listens here; only the Demo agent runs against the fake backend.
                endpoint: McpEndpoint {
                    name: "tutorio".into(),
                    url: "http://127.0.0.1:9/mcp".into(),
                    bearer_token: "demo".into(),
                },
                view: world,
                from_ui: tx,
                _guard: None,
            })
        })
    }

    fn demo_driver(&self) -> Option<Arc<dyn AgentDriver>> {
        let d = DemoDriver::new(Arc::clone(&self.world));
        Some(Arc::new(match self.pace {
            Some(p) => d.with_pace(p),
            None => d,
        }))
    }
}

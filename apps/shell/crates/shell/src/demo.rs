//! A scripted tutor for `AgentKind::Demo`. It needs no CLI and spends nothing: it plays a fixed
//! course walk-through against the in-memory fake world, sending the same `AgentEvent`s and
//! `ToUi` messages a real agent plus tool server would.

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Sender, channel};
use std::thread::JoinHandle;
use std::time::Duration;

use contracts::{
    AgentDriver, AgentEvent, AgentKind, AgentSession, ContractError, CourseId, CourseRequest,
    DriverConfig, ExerciseRole, Level, NextAction, ToUi, ToolStatus,
};
use tokio::sync::mpsc::UnboundedSender;
use tokio::sync::oneshot;

use crate::fake::FakeWorld;

pub struct DemoDriver {
    world: Arc<FakeWorld>,
    pace: Duration,
}

impl DemoDriver {
    pub fn new(world: Arc<FakeWorld>) -> Self {
        Self {
            world,
            pace: Duration::from_millis(18),
        }
    }

    /// Delay between streamed chunks; zero in tests.
    pub fn with_pace(mut self, pace: Duration) -> Self {
        self.pace = pace;
        self
    }
}

enum Cmd {
    Say(String),
    Stop,
}

struct DemoSession {
    tx: Sender<Cmd>,
    cancel: Arc<AtomicBool>,
    join: Option<JoinHandle<()>>,
}

impl AgentSession for DemoSession {
    fn send(&mut self, text: String) -> Result<(), ContractError> {
        self.tx
            .send(Cmd::Say(text))
            .map_err(|_| ContractError::Io("the demo session has ended".into()))
    }

    fn cancel(&mut self) -> Result<(), ContractError> {
        self.cancel.store(true, Ordering::SeqCst);
        Ok(())
    }

    fn shutdown(&mut self) {
        self.cancel.store(true, Ordering::SeqCst);
        // The thread may already be gone.
        let _ = self.tx.send(Cmd::Stop);
        if let Some(j) = self.join.take()
            && j.join().is_err()
        {
            // A panic in the script thread has nowhere better to go; the UI sees a closed channel.
        }
    }
}

impl Drop for DemoSession {
    fn drop(&mut self) {
        self.shutdown();
    }
}

impl AgentDriver for DemoDriver {
    fn kind(&self) -> AgentKind {
        AgentKind::Demo
    }

    fn start(
        &self,
        _config: DriverConfig,
        events: UnboundedSender<AgentEvent>,
    ) -> Result<Box<dyn AgentSession>, ContractError> {
        let (tx, rx) = channel::<Cmd>();
        let cancel = Arc::new(AtomicBool::new(false));
        let mut script = Script {
            world: Arc::clone(&self.world),
            events,
            pace: self.pace,
            cancel: Arc::clone(&cancel),
            course: None,
            next_tool: 0,
        };
        let join = std::thread::Builder::new()
            .name("demo-agent".into())
            .spawn(move || {
                script.emit(AgentEvent::Started {
                    session_id: "demo".into(),
                });
                while let Ok(Cmd::Say(text)) = rx.recv() {
                    script.cancel.store(false, Ordering::SeqCst);
                    let ev = match script.handle(&text) {
                        Ok(()) => AgentEvent::TurnEnded {
                            stop_reason: "end_turn".into(),
                            cost_usd: None,
                        },
                        Err(Stop::Cancelled) => AgentEvent::TurnEnded {
                            stop_reason: "cancelled".into(),
                            cost_usd: None,
                        },
                        Err(Stop::Failed(m)) => AgentEvent::Failed { message: m },
                        Err(Stop::UiGone) => return,
                    };
                    script.emit(ev);
                }
            })
            .map_err(|e| ContractError::Io(format!("could not start the demo agent: {e}")))?;
        Ok(Box::new(DemoSession {
            tx,
            cancel,
            join: Some(join),
        }))
    }
}

enum Stop {
    Cancelled,
    UiGone,
    Failed(String),
}

type Step = Result<(), Stop>;

struct Script {
    world: Arc<FakeWorld>,
    events: UnboundedSender<AgentEvent>,
    pace: Duration,
    cancel: Arc<AtomicBool>,
    course: Option<CourseId>,
    next_tool: u32,
}

impl From<ContractError> for Stop {
    fn from(e: ContractError) -> Self {
        Stop::Failed(e.to_string())
    }
}

impl Script {
    fn emit(&self, e: AgentEvent) {
        // A closed receiver means the app is exiting.
        let _ = self.events.send(e);
    }

    fn check(&self) -> Step {
        if self.cancel.load(Ordering::SeqCst) {
            Err(Stop::Cancelled)
        } else {
            Ok(())
        }
    }

    fn pause(&self) {
        if !self.pace.is_zero() {
            std::thread::sleep(self.pace);
        }
    }

    /// Stream text a few words at a time, like a model would.
    fn say(&self, text: &str) -> Step {
        let mut chunk = String::new();
        let mut words = 0;
        for piece in text.split_inclusive(' ') {
            chunk.push_str(piece);
            words += 1;
            if words == 3 || piece.ends_with('\n') {
                self.check()?;
                self.emit(AgentEvent::Text {
                    delta: std::mem::take(&mut chunk),
                });
                words = 0;
                self.pause();
            }
        }
        if !chunk.is_empty() {
            self.check()?;
            self.emit(AgentEvent::Text { delta: chunk });
        }
        Ok(())
    }

    fn tool(&mut self, title: &str) -> Step {
        self.check()?;
        self.next_tool += 1;
        let id = format!("demo-{}", self.next_tool);
        self.emit(AgentEvent::ToolCall {
            id: id.clone(),
            title: title.into(),
            status: ToolStatus::Running,
        });
        self.pause();
        self.emit(AgentEvent::ToolCall {
            id,
            title: title.into(),
            status: ToolStatus::Completed,
        });
        Ok(())
    }

    fn ui(&self, m: ToUi) -> Step {
        let tx = self.world.to_ui().ok_or(Stop::UiGone)?;
        tx.send(m).map_err(|_| Stop::UiGone)
    }

    /// Mirrors `ask_learner`: blocks until the learner answers in the UI.
    fn ask(&self, question: &str, options: &[&str]) -> Result<String, Stop> {
        let (reply, rx) = oneshot::channel();
        self.ui(ToUi::Ask {
            question: question.into(),
            options: options.iter().map(|s| (*s).to_string()).collect(),
            reply,
        })?;
        rx.blocking_recv().map_err(|_| Stop::UiGone)
    }

    fn handle(&mut self, text: &str) -> Step {
        let lower = text.to_lowercase();
        if text.contains("Create a course") {
            return self.new_course(text);
        }
        if text.contains("opened the course") {
            self.course = self.find_course(text);
            return self.drive();
        }
        if text.contains("learner submitted") {
            return self.grade();
        }
        if self.course.is_some()
            && ["next", "ready", "continue", "yes", "go on"]
                .iter()
                .any(|w| lower.contains(w))
        {
            return self.drive();
        }
        self.say(
            "This is the **demo tutor**: it follows a fixed script and cannot answer free-form questions. Start a course from the home screen, or say `next` to continue the one you have.\n",
        )
    }

    fn find_course(&self, text: &str) -> Option<CourseId> {
        let courses = contracts::LearnerView::courses(&*self.world).ok()?;
        courses
            .iter()
            .find(|c| text.contains(&c.id.to_string()))
            .or(courses.last())
            .map(|c| c.id)
    }

    fn field(text: &str, name: &str) -> String {
        text.lines()
            .find_map(|l| {
                l.trim()
                    .strip_prefix(name)
                    .map(|v| v.trim().trim_end_matches('.').to_string())
            })
            .unwrap_or_default()
    }

    fn new_course(&mut self, text: &str) -> Step {
        let topic = Self::field(text, "Topic:");
        let goal = Self::field(text, "Goal:");
        let level = match Self::field(text, "Level:").to_lowercase().as_str() {
            "advanced" => Level::Advanced,
            "intermediate" => Level::Intermediate,
            _ => Level::Beginner,
        };
        let topic = if topic.is_empty() {
            "Functions".to_string()
        } else {
            topic
        };
        self.say(&format!("Great, I will build a short course on **{topic}**. (Demo mode: the content is canned, but every screen is real.)\n\n"))?;
        self.tool("create_course")?;
        let course = self
            .world
            .create_course(CourseRequest { topic, goal, level })?;
        self.course = Some(course.id);
        self.ui(ToUi::CourseReady { course: course.id })?;
        self.say(&format!(
            "Course ready: *{}* with {} concepts.\n\n",
            course.title,
            course.concepts.len()
        ))?;
        self.drive()
    }

    /// Do what `next_action` says, for as long as it needs no learner input.
    fn drive(&mut self) -> Step {
        let Some(course) = self.course else {
            return self.say("There is no course yet. Create one from the home screen first.\n");
        };
        for _ in 0..6 {
            self.tool("next_action")?;
            match contracts::LearnerView::next_action(&*self.world, course)? {
                NextAction::Teach { concept } | NextAction::Reteach { concept, .. } => {
                    self.say("Next up is a new idea, so I will write you a lesson.\n\n")?;
                    self.tool("write_lesson")?;
                    let lesson = self.world.write_lesson(concept)?;
                    self.world
                        .set_state(concept, contracts::MasteryState::Introduced)?;
                    self.ui(ToUi::LessonReady { lesson: lesson.id })?;
                    self.say("The lesson is on your Lesson screen (press Tab to flip through screens).\n\n")?;
                    let a = self.ask(
                        "Ready for an exercise?",
                        &["Yes, give me an exercise", "Explain it another way"],
                    )?;
                    if !a.to_lowercase().starts_with("yes") {
                        self.say("Think of a function as a vending machine: coins in (parameters), snack out (return value). The machine does not *show* you the snack, it *hands it over*, which is the difference between `return` and `print`.\n\nSay `next` when you want the exercise.\n")?;
                        return Ok(());
                    }
                }
                NextAction::Practice { concept } => {
                    return self.set_exercise(concept, ExerciseRole::Practice);
                }
                NextAction::Transfer { concept } => {
                    return self.set_exercise(concept, ExerciseRole::Transfer);
                }
                NextAction::Review { .. } | NextAction::Exam { .. } => {
                    return self
                        .say("A review or exam is due, but the demo does not script those.\n");
                }
                NextAction::Complete => {
                    return self.say("You have finished the demo course: every concept is proficient. Check the Progress screen.\n");
                }
            }
        }
        Ok(())
    }

    fn set_exercise(&mut self, concept: contracts::ConceptId, role: ExerciseRole) -> Step {
        self.say("Time to practise. I am setting you an exercise.\n\n")?;
        self.tool("create_exercise")?;
        let (ex, ws) = self.world.create_exercise(concept, role)?;
        self.ui(ToUi::ExerciseReady {
            exercise: ex.id,
            workspace: ws,
        })?;
        self.say("Edit the file in your editor (press `e` on the Exercise screen), then press `s` to submit. `h` gives a hint.\n")
    }

    fn grade(&mut self) -> Step {
        self.say("Let me look at your work.\n\n")?;
        self.tool("read_workspace")?;
        self.tool("grade_submission")?;
        let attempt = self.world.grade_last()?;
        let pass = attempt.outcome == contracts::Outcome::Correct;
        let feedback = attempt
            .judgement
            .as_ref()
            .map(|j| j.feedback_markdown.clone())
            .unwrap_or_default();
        self.ui(ToUi::Graded {
            attempt: attempt.id,
        })?;
        self.say(&format!("{feedback}\n\n"))?;
        if pass {
            self.say("Say `next` when you are ready to continue.\n")
        } else {
            self.say("Edit the file and submit again; ask for a hint with `h` if you are stuck.\n")
        }
    }
}

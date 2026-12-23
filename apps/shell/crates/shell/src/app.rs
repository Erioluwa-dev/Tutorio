//! The runtime around the pure reducer: it owns the agent session, the tool server and the
//! channels, turns `Effect`s into actions, and turns what comes back into `Msg`s.
//!
//! Nothing here touches the terminal, so the whole agent/tool/UI loop is testable with the Demo
//! agent. The terminal (and the one effect that needs it, opening an editor) is in `run`.

use std::collections::VecDeque;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use contracts::{AgentEvent, AgentKind, AgentSession, DriverConfig, LearnerView, ToUi};
use tokio::sync::mpsc::{UnboundedReceiver, UnboundedSender, unbounded_channel};

use crate::agents::{self, AgentChoice};
use crate::backend::{Backend, ToolServer, ToolServerConfig};
use crate::prompt::SYSTEM_PROMPT;
use crate::state::{App, Effect, HomeCourse, Msg, ProgressData};

pub type BackendFactory = Arc<dyn Fn(AgentKind) -> Arc<dyn Backend> + Send + Sync>;

/// What `Wiring::apply` could not do itself.
#[derive(Debug, PartialEq, Eq)]
pub enum Control {
    Continue,
    Quit,
    /// Open `$EDITOR` here; needs the terminal, so the caller does it and reports back.
    Editor(PathBuf),
}

pub struct Wiring {
    session: Option<Box<dyn AgentSession>>,
    server: Option<ToolServer>,
    pub agent_rx: UnboundedReceiver<AgentEvent>,
    pub ui_rx: UnboundedReceiver<ToUi>,
    agent_tx: UnboundedSender<AgentEvent>,
    ui_tx: UnboundedSender<ToUi>,
    choices: Vec<AgentChoice>,
    data_dir: PathBuf,
    factory: BackendFactory,
}

impl Wiring {
    pub fn new(choices: Vec<AgentChoice>, data_dir: PathBuf, factory: BackendFactory) -> Self {
        let (agent_tx, agent_rx) = unbounded_channel();
        let (ui_tx, ui_rx) = unbounded_channel();
        Self {
            session: None,
            server: None,
            agent_rx,
            ui_rx,
            agent_tx,
            ui_tx,
            choices,
            data_dir,
            factory,
        }
    }

    fn view(&self) -> Option<Arc<dyn LearnerView>> {
        self.server.as_ref().map(|s| Arc::clone(&s.view))
    }

    /// Resolve a tool-server message into reducer messages, looking content up in the store.
    pub fn resolve(&self, ui: ToUi) -> Vec<Msg> {
        match self.view() {
            Some(v) => resolve(&*v, ui),
            None => Vec::new(),
        }
    }

    /// Stop the agent and drop anything it is waiting on. Dropping pending `Ask` senders first
    /// matters: a scripted or real agent blocked on an answer would otherwise never exit.
    async fn teardown(&mut self, app: &mut App) {
        app.ask = None;
        self.ui_rx.close();
        while self.ui_rx.try_recv().is_ok() {}
        self.server = None;
        if let Some(mut s) = self.session.take() {
            // Shutdown joins threads and waits on the child, so keep it off the async workers.
            if tokio::task::spawn_blocking(move || s.shutdown())
                .await
                .is_err()
            {
                app.notice = Some("The tutor did not shut down cleanly.".into());
            }
        }
        let (agent_tx, agent_rx) = unbounded_channel();
        let (ui_tx, ui_rx) = unbounded_channel();
        self.agent_tx = agent_tx;
        self.agent_rx = agent_rx;
        self.ui_tx = ui_tx;
        self.ui_rx = ui_rx;
    }

    pub async fn shutdown(&mut self, app: &mut App) {
        self.teardown(app).await;
    }

    async fn start_agent(&mut self, app: &mut App, kind: AgentKind) -> Result<(), String> {
        self.teardown(app).await;
        let backend = (self.factory)(kind);
        let cfg = ToolServerConfig {
            data_dir: self.data_dir.clone(),
            solvers: agents::solvers_for(kind, &self.choices),
            author: kind,
        };
        let server = backend
            .start(cfg, self.ui_tx.clone())
            .await
            .map_err(|e| format!("Could not start the tutor tools: {e}"))?;
        let driver = agents::driver_for(kind, &*backend).map_err(|e| e.to_string())?;
        // An empty directory of its own: the agent never sees the learner's files.
        let cwd = self
            .data_dir
            .join("sessions")
            .join(uuid::Uuid::new_v4().to_string());
        std::fs::create_dir_all(&cwd)
            .map_err(|e| format!("Could not create {}: {e}", cwd.display()))?;
        let config = DriverConfig {
            kind,
            program: None,
            args: vec![],
            model: None,
            system_prompt: SYSTEM_PROMPT.to_string(),
            cwd,
            mcp: server.endpoint.clone(),
            env: vec![],
        };
        let session = driver
            .start(config, self.agent_tx.clone())
            .map_err(|e| e.to_string())?;
        self.session = Some(session);
        self.server = Some(server);
        Ok(())
    }

    /// Apply a message and everything it triggers. Returns what the caller must do itself.
    pub async fn apply(&mut self, app: &mut App, msg: Msg) -> Control {
        let mut queue = VecDeque::from([msg]);
        let mut control = Control::Continue;
        while let Some(m) = queue.pop_front() {
            for e in app.update(m) {
                match self.perform(app, e, &mut queue).await {
                    Control::Continue => {}
                    c => control = c,
                }
            }
        }
        control
    }

    async fn perform(&mut self, app: &mut App, e: Effect, out: &mut VecDeque<Msg>) -> Control {
        match e {
            Effect::StartAgent(kind) => match self.start_agent(app, kind).await {
                Ok(()) => {
                    if let Err(err) = agents::save_choice(kind) {
                        out.push_back(Msg::Notice(format!(
                            "Could not remember your choice: {err}"
                        )));
                    }
                    out.push_back(Msg::AgentReady(kind));
                }
                Err(m) => out.push_back(Msg::AgentStartFailed(m)),
            },
            Effect::StopAgent => self.teardown(app).await,
            Effect::SendAgent(text) => {
                let r = self.session.as_mut().map(|s| s.send(text));
                if let Some(Err(err)) = r {
                    out.push_back(Msg::Agent(AgentEvent::Failed {
                        message: err.to_string(),
                    }));
                }
            }
            Effect::CancelAgent => {
                if let Some(Err(err)) = self.session.as_mut().map(|s| s.cancel()) {
                    out.push_back(Msg::Notice(format!("Could not stop the tutor: {err}")));
                }
            }
            Effect::Ui(m) => {
                let sent = self.server.as_ref().map(|s| s.from_ui.send(m));
                if !matches!(sent, Some(Ok(()))) {
                    out.push_back(Msg::Notice("The tutor tools are not running.".into()));
                }
            }
            Effect::AnswerAsk(reply, answer) => {
                if reply.send(answer).is_err() {
                    out.push_back(Msg::Notice(
                        "The tutor stopped waiting for that answer.".into(),
                    ));
                }
            }
            Effect::RefreshHome => {
                if let Some(v) = self.view() {
                    match home_data(&*v) {
                        Ok(h) => out.push_back(Msg::HomeData(h)),
                        Err(e) => out.push_back(Msg::Notice(e)),
                    }
                }
            }
            Effect::RefreshProgress(id) => {
                if let Some(v) = self.view() {
                    match progress_data(&*v, id) {
                        Ok(p) => out.push_back(Msg::ProgressData(Box::new(p))),
                        Err(e) => out.push_back(Msg::Notice(e)),
                    }
                }
            }
            Effect::OpenEditor(p) => return Control::Editor(p),
            Effect::Quit => return Control::Quit,
        }
        Control::Continue
    }
}

fn home_data(v: &dyn LearnerView) -> Result<Vec<HomeCourse>, String> {
    let courses = v.courses().map_err(|e| e.to_string())?;
    courses
        .into_iter()
        .map(|course| {
            let state = v.learner_state(course.id).map_err(|e| e.to_string())?;
            Ok(HomeCourse { course, state })
        })
        .collect()
}

fn progress_data(v: &dyn LearnerView, id: contracts::CourseId) -> Result<ProgressData, String> {
    let course = v
        .course(id)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "That course no longer exists.".to_string())?;
    let state = v.learner_state(id).map_err(|e| e.to_string())?;
    let next = v.next_action(id).map_err(|e| e.to_string())?;
    Ok(ProgressData {
        course,
        state,
        next,
    })
}

/// The view API is keyed by concept, so finding something by its own id means walking courses.
fn concepts_of(v: &dyn LearnerView) -> Vec<contracts::ConceptId> {
    v.courses()
        .map(|cs| {
            cs.iter()
                .flat_map(|c| c.concepts.iter().map(|k| k.id))
                .collect()
        })
        .unwrap_or_default()
}

pub fn resolve(v: &dyn LearnerView, ui: ToUi) -> Vec<Msg> {
    let missing = |what: &str| {
        vec![Msg::Notice(format!(
            "Could not find the new {what} in the store."
        ))]
    };
    match ui {
        ToUi::CourseReady { course } => vec![Msg::CourseReady(course)],
        ToUi::LessonReady { lesson } => concepts_of(v)
            .into_iter()
            .find_map(|c| v.lessons(c).ok()?.into_iter().find(|l| l.id == lesson))
            .map_or_else(
                || missing("lesson"),
                |l| vec![Msg::LessonLoaded(Box::new(l))],
            ),
        ToUi::ExerciseReady {
            exercise,
            workspace,
        } => concepts_of(v)
            .into_iter()
            .find_map(|c| v.exercises(c).ok()?.into_iter().find(|e| e.id == exercise))
            .map_or_else(
                || missing("exercise"),
                |e| {
                    vec![Msg::ExerciseLoaded {
                        exercise: Box::new(e),
                        workspace,
                    }]
                },
            ),
        ToUi::ExamReady { workspace, .. } => vec![Msg::ExamReady { workspace }],
        ToUi::Rejected { what, reason } => vec![Msg::Rejected { what, reason }],
        ToUi::Submitted { target, tests } => vec![Msg::Submitted { target, tests }],
        ToUi::Graded { attempt } => concepts_of(v)
            .into_iter()
            .find_map(|c| v.attempts(c).ok()?.into_iter().find(|a| a.id == attempt))
            .map_or_else(
                || missing("grade"),
                |a| vec![Msg::GradedLoaded(Box::new(a))],
            ),
        ToUi::Hint { level, text, .. } => vec![Msg::Hint { level, text }],
        ToUi::Ask {
            question,
            options,
            reply,
        } => vec![Msg::Ask {
            question,
            options,
            reply,
        }],
    }
}

/// Pause between idle redraws; also drives the spinner.
pub const TICK: Duration = Duration::from_millis(120);

#[cfg(test)]
mod tests {
    use super::*;
    use crate::backend::RealBackend;
    use crate::state::{AgentState, ChatItem, Screen};
    use ratatui::crossterm::event::{KeyCode, KeyEvent, KeyEventKind, KeyEventState, KeyModifiers};

    fn key(code: KeyCode) -> Msg {
        Msg::Key(KeyEvent {
            code,
            modifiers: KeyModifiers::NONE,
            kind: KeyEventKind::Press,
            state: KeyEventState::NONE,
        })
    }

    fn demo_choices() -> Vec<AgentChoice> {
        vec![AgentChoice {
            kind: AgentKind::Demo,
            available: true,
            detail: String::new(),
        }]
    }

    fn test_wiring() -> (Wiring, PathBuf) {
        let dir = std::env::temp_dir().join(format!("tutorio-shell-test-{}", uuid::Uuid::new_v4()));
        let factory: BackendFactory =
            Arc::new(|_| Arc::new(RealBackend::demo().with_pace(Duration::ZERO)));
        (Wiring::new(demo_choices(), dir.clone(), factory), dir)
    }

    /// Feed agent and tool-server messages into the app until `done` holds.
    async fn pump_until(w: &mut Wiring, app: &mut App, done: impl Fn(&App) -> bool) {
        let deadline = tokio::time::Instant::now() + Duration::from_secs(20);
        while !done(app) {
            tokio::select! {
                Some(e) = w.agent_rx.recv() => { w.apply(app, Msg::Agent(e)).await; }
                Some(u) = w.ui_rx.recv() => {
                    for m in w.resolve(u) {
                        w.apply(app, m).await;
                    }
                }
                () = tokio::time::sleep_until(deadline) => panic!("timed out; items: {:?}", app.items),
            }
        }
    }

    fn type_text(app: &mut App, s: &str) {
        for c in s.chars() {
            app.update(key(KeyCode::Char(c)));
        }
    }

    #[tokio::test]
    async fn demo_session_runs_from_course_request_to_graded_exercise() {
        let (mut w, dir) = test_wiring();
        let mut app = App::new(demo_choices(), None);

        // Pick the demo agent; this starts the real tool server and the scripted tutor.
        w.apply(&mut app, key(KeyCode::Enter)).await;
        assert_eq!(app.agent, AgentState::Ready(AgentKind::Demo));

        // New course form -> request.
        w.apply(&mut app, key(KeyCode::Char('n'))).await;
        type_text(&mut app, "Functions");
        w.apply(&mut app, key(KeyCode::Enter)).await;
        w.apply(&mut app, key(KeyCode::Enter)).await;
        w.apply(&mut app, key(KeyCode::Enter)).await;
        assert!(app.busy);

        // The scripted tutor creates the course and a lesson, then asks a question.
        pump_until(&mut w, &mut app, |a| a.ask.is_some()).await;
        assert!(
            app.lesson.is_some(),
            "lesson should have arrived before the question"
        );
        assert_eq!(app.home.len(), 1);

        // Answer "Yes, give me an exercise" (first option).
        w.apply(&mut app, key(KeyCode::Enter)).await;
        pump_until(&mut w, &mut app, |a| a.exercise.is_some() && !a.busy).await;
        assert_eq!(app.screen, Screen::Exercise);
        let ws = app
            .exercise
            .as_ref()
            .map(|e| e.workspace.clone())
            .unwrap_or_default();
        assert!(ws.join("greet.py").exists());

        // Submit the unfinished starter: tests fail, and the tutor still grades it.
        w.apply(&mut app, key(KeyCode::Char('s'))).await;
        pump_until(&mut w, &mut app, |a| {
            a.exercise.as_ref().is_some_and(|e| e.result.is_some()) && !a.busy
        })
        .await;
        let failed = app
            .exercise
            .as_ref()
            .and_then(|e| e.result.as_ref())
            .map(|r| r.outcome);
        assert_eq!(failed, Some(contracts::Outcome::Incorrect));

        // Fix the file in the workspace, submit again, and mastery moves.
        std::fs::write(
            ws.join("greet.py"),
            "def greet():\n    return \"Hello, world!\"\n",
        )
        .unwrap_or_default();
        w.apply(&mut app, key(KeyCode::Char('h'))).await;
        pump_until(&mut w, &mut app, |a| {
            a.exercise.as_ref().is_some_and(|e| !e.hints.is_empty())
        })
        .await;
        w.apply(&mut app, key(KeyCode::Char('s'))).await;
        pump_until(&mut w, &mut app, |a| {
            a.exercise
                .as_ref()
                .and_then(|e| e.result.as_ref())
                .is_some_and(|r| r.outcome == contracts::Outcome::Correct)
                && !a.busy
        })
        .await;
        let hint_used = app
            .exercise
            .as_ref()
            .and_then(|e| e.result.as_ref())
            .map(|r| r.hints_used);
        assert_eq!(hint_used, Some(1));
        let developing = app.home.first().map(|h| h.state.concepts[0].state);
        assert_eq!(developing, Some(contracts::MasteryState::Developing));

        // The chat shows tool calls and the grading note.
        assert!(
            app.items
                .iter()
                .any(|i| matches!(i, ChatItem::Tool { title, .. } if title == "grade_submission"))
        );

        w.shutdown(&mut app).await;

        // Restart over the same data dir: Demo runs on the real tool server, so the course,
        // its attempts and mastery are read back from the store.
        let factory: BackendFactory =
            Arc::new(|_| Arc::new(RealBackend::demo().with_pace(Duration::ZERO)));
        let mut w = Wiring::new(demo_choices(), dir.clone(), factory);
        let mut app = App::new(demo_choices(), None);
        w.apply(&mut app, key(KeyCode::Enter)).await;
        let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
        while app.home.is_empty() && tokio::time::Instant::now() < deadline {
            tokio::time::sleep(Duration::from_millis(20)).await;
            w.apply(&mut app, Msg::Tick).await;
        }
        assert_eq!(app.home.len(), 1, "the course did not survive a restart");
        let after = app.home.first().map(|h| h.state.concepts[0].state);
        assert_eq!(after, Some(contracts::MasteryState::Developing));
        assert!(dir.join("demo").join("tutorio.db").exists());
        w.shutdown(&mut app).await;
        std::fs::remove_dir_all(dir).unwrap_or_default();
    }

    #[tokio::test]
    async fn quitting_while_the_tutor_waits_on_a_question_does_not_hang() {
        let (mut w, dir) = test_wiring();
        let mut app = App::new(demo_choices(), None);
        w.apply(&mut app, key(KeyCode::Enter)).await;
        w.apply(&mut app, key(KeyCode::Char('n'))).await;
        type_text(&mut app, "Functions");
        for _ in 0..3 {
            w.apply(&mut app, key(KeyCode::Enter)).await;
        }
        pump_until(&mut w, &mut app, |a| a.ask.is_some()).await;
        let r = tokio::time::timeout(Duration::from_secs(5), w.shutdown(&mut app)).await;
        assert!(r.is_ok(), "shutdown hung on a pending question");
        std::fs::remove_dir_all(dir).unwrap_or_default();
    }

    #[tokio::test]
    async fn cancel_stops_a_streaming_turn() {
        let dir = std::env::temp_dir().join(format!("tutorio-shell-test-{}", uuid::Uuid::new_v4()));
        let factory: BackendFactory =
            Arc::new(|_| Arc::new(RealBackend::demo().with_pace(Duration::from_millis(30))));
        let mut w = Wiring::new(demo_choices(), dir.clone(), factory);
        let mut app = App::new(demo_choices(), None);
        w.apply(&mut app, key(KeyCode::Enter)).await;
        w.apply(&mut app, key(KeyCode::Char('c'))).await;
        type_text(&mut app, "hello there");
        w.apply(&mut app, key(KeyCode::Enter)).await;
        assert!(app.busy);
        let m = Msg::Key(KeyEvent {
            code: KeyCode::Char('c'),
            modifiers: KeyModifiers::CONTROL,
            kind: KeyEventKind::Press,
            state: KeyEventState::NONE,
        });
        w.apply(&mut app, m).await;
        pump_until(&mut w, &mut app, |a| !a.busy).await;
        w.shutdown(&mut app).await;
        std::fs::remove_dir_all(dir).unwrap_or_default();
    }
}

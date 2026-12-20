//! UI state and its reducer. `App::update` is pure: a message goes in, effects come out, and the
//! runtime in `app.rs` performs the effects. That keeps all screen logic testable without a
//! terminal, an agent or a tool server.

use std::collections::VecDeque;
use std::path::PathBuf;

use contracts::{
    AgentEvent, AgentKind, Attempt, AttemptTarget, Course, CourseId, Exercise, FromUi,
    LearnerState, Lesson, Level, MasteryState, NextAction, Task, TestRun, ToolStatus,
};
use ratatui::crossterm::event::{KeyCode, KeyEvent, KeyEventKind, KeyModifiers};
use tokio::sync::oneshot;

use crate::agents::{AgentChoice, label};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Screen {
    Picker,
    Home,
    NewCourse,
    Chat,
    Lesson,
    Exercise,
    Progress,
}

impl Screen {
    pub fn title(self) -> &'static str {
        match self {
            Screen::Picker => "Choose your tutor",
            Screen::Home => "Courses",
            Screen::NewCourse => "New course",
            Screen::Chat => "Chat",
            Screen::Lesson => "Lesson",
            Screen::Exercise => "Exercise",
            Screen::Progress => "Progress",
        }
    }

    /// Tab cycles through the session views.
    fn next_view(self) -> Screen {
        match self {
            Screen::Chat => Screen::Lesson,
            Screen::Lesson => Screen::Exercise,
            Screen::Exercise => Screen::Progress,
            _ => Screen::Chat,
        }
    }
}

#[derive(Clone, Debug)]
pub struct HomeCourse {
    pub course: Course,
    pub state: LearnerState,
}

#[derive(Clone, Debug)]
pub struct ProgressData {
    pub course: Course,
    pub state: LearnerState,
    pub next: NextAction,
}

#[derive(Clone, Debug)]
pub struct ExerciseView {
    pub exercise: Exercise,
    pub workspace: PathBuf,
    pub hints: Vec<(u8, String)>,
    pub result: Option<Attempt>,
}

#[derive(Debug)]
pub enum ChatItem {
    User(String),
    Agent(String),
    Tool {
        id: String,
        title: String,
        status: ToolStatus,
    },
    Note(String),
    Error(String),
}

#[derive(Debug)]
pub struct AskState {
    pub question: String,
    pub options: Vec<String>,
    pub selected: usize,
    reply: Option<oneshot::Sender<String>>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum AgentState {
    None,
    Starting(AgentKind),
    Ready(AgentKind),
}

/// A single-line text input with a cursor counted in characters.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Input {
    pub text: String,
    pub cursor: usize,
}

impl Input {
    fn byte(&self, chars: usize) -> usize {
        self.text
            .char_indices()
            .nth(chars)
            .map_or(self.text.len(), |(i, _)| i)
    }

    pub fn insert(&mut self, c: char) {
        let at = self.byte(self.cursor);
        self.text.insert(at, c);
        self.cursor += 1;
    }

    pub fn backspace(&mut self) {
        if self.cursor > 0 {
            let at = self.byte(self.cursor - 1);
            self.text.remove(at);
            self.cursor -= 1;
        }
    }

    pub fn delete(&mut self) {
        if self.cursor < self.text.chars().count() {
            let at = self.byte(self.cursor);
            self.text.remove(at);
        }
    }

    pub fn left(&mut self) {
        self.cursor = self.cursor.saturating_sub(1);
    }

    pub fn right(&mut self) {
        self.cursor = (self.cursor + 1).min(self.text.chars().count());
    }

    pub fn take(&mut self) -> String {
        self.cursor = 0;
        std::mem::take(&mut self.text)
    }

    fn key(&mut self, k: &KeyEvent) -> bool {
        match k.code {
            KeyCode::Char(c) if !k.modifiers.contains(KeyModifiers::CONTROL) => self.insert(c),
            KeyCode::Backspace => self.backspace(),
            KeyCode::Delete => self.delete(),
            KeyCode::Left => self.left(),
            KeyCode::Right => self.right(),
            KeyCode::Home => self.cursor = 0,
            KeyCode::End => self.cursor = self.text.chars().count(),
            _ => return false,
        }
        true
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FormField {
    Topic,
    Goal,
    Level,
}

#[derive(Clone, Debug)]
pub struct CourseForm {
    pub topic: Input,
    pub goal: Input,
    pub level: Level,
    pub field: FormField,
}

impl Default for CourseForm {
    fn default() -> Self {
        Self {
            topic: Input::default(),
            goal: Input::default(),
            level: Level::Beginner,
            field: FormField::Topic,
        }
    }
}

#[derive(Debug)]
pub enum Msg {
    Key(KeyEvent),
    Tick,
    Agent(AgentEvent),
    AgentReady(AgentKind),
    AgentStartFailed(String),
    HomeData(Vec<HomeCourse>),
    ProgressData(Box<ProgressData>),
    CourseReady(CourseId),
    LessonLoaded(Box<Lesson>),
    ExerciseLoaded {
        exercise: Box<Exercise>,
        workspace: PathBuf,
    },
    ExamReady {
        workspace: PathBuf,
    },
    Rejected {
        what: String,
        reason: String,
    },
    Submitted {
        target: AttemptTarget,
        tests: Option<TestRun>,
    },
    GradedLoaded(Box<Attempt>),
    Hint {
        level: u8,
        text: String,
    },
    Ask {
        question: String,
        options: Vec<String>,
        reply: oneshot::Sender<String>,
    },
    EditorClosed(Result<(), String>),
    Notice(String),
}

#[derive(Debug)]
pub enum Effect {
    StartAgent(AgentKind),
    StopAgent,
    SendAgent(String),
    CancelAgent,
    Ui(FromUi),
    AnswerAsk(oneshot::Sender<String>, String),
    OpenEditor(PathBuf),
    RefreshHome,
    RefreshProgress(CourseId),
    Quit,
}

const SUBMITTING: &str = "Submitting...";

pub struct App {
    pub screen: Screen,
    pub choices: Vec<AgentChoice>,
    pub picker_sel: usize,
    pub agent: AgentState,
    pub home: Vec<HomeCourse>,
    pub home_sel: usize,
    pub form: CourseForm,
    pub items: Vec<ChatItem>,
    /// Index in `items` of the agent text block still being streamed this turn.
    streaming: Option<usize>,
    pub input: Input,
    /// Lines scrolled up from the bottom of the chat; 0 follows new text.
    pub chat_scroll: usize,
    pub busy: bool,
    pub thinking: bool,
    pub ask: Option<AskState>,
    queued: VecDeque<String>,
    pub cost_usd: f64,
    pub current_course: Option<CourseId>,
    pub lesson: Option<Lesson>,
    pub lesson_scroll: usize,
    pub exercise: Option<ExerciseView>,
    pub exercise_scroll: usize,
    pub progress: Option<ProgressData>,
    pub progress_scroll: usize,
    pub notice: Option<String>,
    pub tick: u64,
}

impl App {
    pub fn new(choices: Vec<AgentChoice>, remembered: Option<AgentKind>) -> Self {
        let picker_sel = remembered
            .and_then(|k| choices.iter().position(|c| c.kind == k && c.available))
            .or_else(|| choices.iter().position(|c| c.available))
            .unwrap_or(0);
        Self {
            screen: Screen::Picker,
            choices,
            picker_sel,
            agent: AgentState::None,
            home: Vec::new(),
            home_sel: 0,
            form: CourseForm::default(),
            items: Vec::new(),
            streaming: None,
            input: Input::default(),
            chat_scroll: 0,
            busy: false,
            thinking: false,
            ask: None,
            queued: VecDeque::new(),
            cost_usd: 0.0,
            current_course: None,
            lesson: None,
            lesson_scroll: 0,
            exercise: None,
            exercise_scroll: 0,
            progress: None,
            progress_scroll: 0,
            notice: None,
            tick: 0,
        }
    }

    pub fn agent_label(&self) -> Option<&'static str> {
        match self.agent {
            AgentState::Ready(k) | AgentState::Starting(k) => Some(label(k)),
            AgentState::None => None,
        }
    }

    /// Drop the "Submitting..." notice once the submission has an answer; other notices stay.
    fn clear_submitting(&mut self) {
        if self.notice.as_deref() == Some(SUBMITTING) {
            self.notice = None;
        }
    }

    fn note(&mut self, s: impl Into<String>) {
        self.items.push(ChatItem::Note(s.into()));
        self.chat_scroll = 0;
    }

    /// Send a turn to the agent, or queue it if one is running.
    fn send_to_agent(&mut self, text: String, fx: &mut Vec<Effect>) {
        if !matches!(self.agent, AgentState::Ready(_)) {
            self.notice = Some("The tutor is not ready yet.".into());
            return;
        }
        if self.busy {
            self.queued.push_back(text);
        } else {
            self.busy = true;
            self.chat_scroll = 0;
            fx.push(Effect::SendAgent(text));
        }
    }

    pub fn update(&mut self, msg: Msg) -> Vec<Effect> {
        let mut fx = Vec::new();
        match msg {
            Msg::Key(k) => {
                if k.kind != KeyEventKind::Release {
                    self.on_key(k, &mut fx);
                }
            }
            Msg::Tick => self.tick = self.tick.wrapping_add(1),
            Msg::Agent(e) => self.on_agent(e, &mut fx),
            Msg::AgentReady(kind) => {
                self.agent = AgentState::Ready(kind);
                self.notice = Some(format!("{} is ready.", label(kind)));
                fx.push(Effect::RefreshHome);
            }
            Msg::AgentStartFailed(m) => {
                self.agent = AgentState::None;
                self.screen = Screen::Picker;
                self.notice = Some(m);
            }
            Msg::HomeData(h) => {
                self.home = h;
                self.home_sel = self.home_sel.min(self.home.len().saturating_sub(1));
            }
            Msg::ProgressData(p) => {
                self.progress = Some(*p);
            }
            Msg::CourseReady(id) => {
                self.current_course = Some(id);
                self.note("Course created.");
                fx.push(Effect::RefreshHome);
                fx.push(Effect::RefreshProgress(id));
            }
            Msg::LessonLoaded(l) => {
                self.note(format!("Lesson ready: {}", l.title));
                self.lesson = Some(*l);
                self.lesson_scroll = 0;
                self.screen = Screen::Lesson;
            }
            Msg::ExerciseLoaded {
                exercise,
                workspace,
            } => {
                self.note(format!("Exercise ready: {}", exercise.title));
                self.exercise = Some(ExerciseView {
                    exercise: *exercise,
                    workspace,
                    hints: Vec::new(),
                    result: None,
                });
                self.exercise_scroll = 0;
                self.screen = Screen::Exercise;
            }
            Msg::ExamReady { workspace } => {
                self.note(format!("Exam ready in {}", workspace.display()));
            }
            Msg::Rejected { what, reason } => {
                self.clear_submitting();
                self.note(format!("Rejected {what}: {reason}"));
            }
            Msg::Submitted { target, tests } => {
                self.clear_submitting();
                self.screen = Screen::Chat;
                self.note(format!("Submitted. {}", tests_summary(tests.as_ref())));
                self.send_to_agent(submission_message(&target, tests.as_ref()), &mut fx);
            }
            Msg::GradedLoaded(a) => {
                self.clear_submitting();
                self.note(format!("Graded: {}", outcome_label(a.outcome)));
                if let Some(ex) = self.exercise.as_mut() {
                    ex.result = Some(*a);
                    // The verdict and feedback live on the exercise screen; the tutor's own
                    // explanation keeps streaming into the chat behind it.
                    if self.screen == Screen::Chat {
                        self.screen = Screen::Exercise;
                        self.exercise_scroll = usize::MAX;
                    }
                }
                if let Some(c) = self.current_course {
                    fx.push(Effect::RefreshProgress(c));
                }
                fx.push(Effect::RefreshHome);
            }
            Msg::Hint { level, text } => {
                if let Some(ex) = self.exercise.as_mut() {
                    ex.hints.push((level, text));
                    // Hints are listed after the task; jump to them (the draw clamps this).
                    self.exercise_scroll = usize::MAX;
                }
                self.notice = Some(format!("Hint {level} added below the task."));
            }
            Msg::Ask {
                question,
                options,
                reply,
            } => {
                self.screen = Screen::Chat;
                self.ask = Some(AskState {
                    question,
                    options,
                    selected: 0,
                    reply: Some(reply),
                });
                self.chat_scroll = 0;
            }
            Msg::Notice(n) => self.notice = Some(n),
            Msg::EditorClosed(r) => {
                if let Err(e) = r {
                    self.notice = Some(e);
                }
            }
        }
        fx
    }

    fn on_agent(&mut self, e: AgentEvent, fx: &mut Vec<Effect>) {
        match e {
            AgentEvent::Started { .. } => {}
            AgentEvent::Text { delta } => {
                self.thinking = false;
                // Keep appending to the block being streamed even if notes landed after it, so a
                // note never splits a sentence; anything else (tool, error, user) ends the block.
                let open = self.streaming.filter(|&i| {
                    matches!(self.items.get(i), Some(ChatItem::Agent(_)))
                        && self.items[i + 1..]
                            .iter()
                            .all(|it| matches!(it, ChatItem::Note(_)))
                });
                match open.and_then(|i| self.items.get_mut(i)) {
                    Some(ChatItem::Agent(s)) => s.push_str(&delta),
                    _ => {
                        self.items.push(ChatItem::Agent(delta));
                        self.streaming = Some(self.items.len() - 1);
                    }
                }
            }
            AgentEvent::Thought { .. } => self.thinking = true,
            AgentEvent::ToolCall { id, title, status } => {
                self.thinking = false;
                let existing = self.items.iter_mut().rev().find_map(|i| match i {
                    ChatItem::Tool {
                        id: i_id,
                        title: t,
                        status: s,
                    } if *i_id == id => Some((t, s)),
                    _ => None,
                });
                match existing {
                    Some((t, s)) => {
                        *t = title;
                        *s = status;
                    }
                    None => self.items.push(ChatItem::Tool { id, title, status }),
                }
            }
            AgentEvent::TurnEnded { cost_usd, .. } => {
                self.end_turn(fx);
                self.cost_usd += cost_usd.unwrap_or(0.0);
            }
            AgentEvent::Failed { message } => {
                self.items.push(ChatItem::Error(message));
                self.chat_scroll = 0;
                self.end_turn(fx);
            }
        }
    }

    fn end_turn(&mut self, fx: &mut Vec<Effect>) {
        self.streaming = None;
        self.busy = false;
        self.thinking = false;
        if let Some(next) = self.queued.pop_front() {
            self.send_to_agent(next, fx);
        }
    }

    // ───────────── keys ─────────────

    fn on_key(&mut self, k: KeyEvent, fx: &mut Vec<Effect>) {
        self.notice = None;
        let ctrl = k.modifiers.contains(KeyModifiers::CONTROL);
        if ctrl && k.code == KeyCode::Char('q') {
            fx.push(Effect::Quit);
            return;
        }
        if ctrl && k.code == KeyCode::Char('c') {
            if self.busy {
                fx.push(Effect::CancelAgent);
                self.notice = Some("Stopping the tutor...".into());
            } else {
                fx.push(Effect::Quit);
            }
            return;
        }
        match self.screen {
            Screen::Picker => self.key_picker(&k, fx),
            Screen::Home => self.key_home(&k, fx),
            Screen::NewCourse => self.key_form(&k, fx),
            Screen::Chat => self.key_chat(&k, fx),
            Screen::Lesson | Screen::Progress => self.key_reader(&k),
            Screen::Exercise => self.key_exercise(&k, fx),
        }
    }

    fn key_picker(&mut self, k: &KeyEvent, fx: &mut Vec<Effect>) {
        let n = self.choices.len();
        match k.code {
            KeyCode::Up | KeyCode::Char('k') => {
                self.picker_sel = (self.picker_sel + n - 1) % n.max(1)
            }
            KeyCode::Down | KeyCode::Char('j') => {
                self.picker_sel = (self.picker_sel + 1) % n.max(1)
            }
            KeyCode::Char('q') | KeyCode::Esc => fx.push(Effect::Quit),
            KeyCode::Enter => {
                let Some(c) = self.choices.get(self.picker_sel) else {
                    return;
                };
                if !c.available {
                    self.notice = Some(format!("{}: {}", label(c.kind), c.detail));
                    return;
                }
                let kind = c.kind;
                self.agent = AgentState::Starting(kind);
                self.screen = Screen::Home;
                self.items.clear();
                self.busy = false;
                self.queued.clear();
                fx.push(Effect::StartAgent(kind));
            }
            _ => {}
        }
    }

    fn selected_course(&self) -> Option<&HomeCourse> {
        self.home.get(self.home_sel)
    }

    fn key_home(&mut self, k: &KeyEvent, fx: &mut Vec<Effect>) {
        let n = self.home.len();
        match k.code {
            KeyCode::Up | KeyCode::Char('k') => self.home_sel = self.home_sel.saturating_sub(1),
            KeyCode::Down | KeyCode::Char('j') => {
                self.home_sel = (self.home_sel + 1).min(n.saturating_sub(1))
            }
            KeyCode::Char('n') => {
                self.form = CourseForm::default();
                self.screen = Screen::NewCourse;
            }
            KeyCode::Char('c') => self.screen = Screen::Chat,
            KeyCode::Char('p') => {
                if let Some(id) = self
                    .selected_course()
                    .map(|h| h.course.id)
                    .or(self.current_course)
                {
                    self.current_course = Some(id);
                    fx.push(Effect::RefreshProgress(id));
                }
                self.screen = Screen::Progress;
            }
            KeyCode::Char('a') => {
                fx.push(Effect::StopAgent);
                self.agent = AgentState::None;
                self.ask = None;
                self.busy = false;
                self.queued.clear();
                self.screen = Screen::Picker;
            }
            KeyCode::Char('q') => fx.push(Effect::Quit),
            KeyCode::Enter => {
                let Some(h) = self.selected_course() else {
                    self.notice = Some("No courses yet. Press n to create one.".into());
                    return;
                };
                let (id, title) = (h.course.id, h.course.title.clone());
                self.current_course = Some(id);
                self.screen = Screen::Chat;
                self.items
                    .push(ChatItem::User(format!("Continue \"{title}\"")));
                self.send_to_agent(open_course_message(id, &title), fx);
                fx.push(Effect::RefreshProgress(id));
            }
            _ => {}
        }
    }

    fn key_form(&mut self, k: &KeyEvent, fx: &mut Vec<Effect>) {
        let f = &mut self.form;
        match k.code {
            KeyCode::Esc => self.screen = Screen::Home,
            KeyCode::Tab | KeyCode::Down => {
                f.field = match f.field {
                    FormField::Topic => FormField::Goal,
                    FormField::Goal => FormField::Level,
                    FormField::Level => FormField::Topic,
                }
            }
            KeyCode::BackTab | KeyCode::Up => {
                f.field = match f.field {
                    FormField::Topic => FormField::Level,
                    FormField::Goal => FormField::Topic,
                    FormField::Level => FormField::Goal,
                }
            }
            KeyCode::Enter => match f.field {
                FormField::Topic => f.field = FormField::Goal,
                FormField::Goal => f.field = FormField::Level,
                FormField::Level => self.submit_form(fx),
            },
            KeyCode::Left | KeyCode::Right if f.field == FormField::Level => {
                let order = [Level::Beginner, Level::Intermediate, Level::Advanced];
                let i = order.iter().position(|l| *l == f.level).unwrap_or(0);
                let j = if k.code == KeyCode::Right {
                    (i + 1) % 3
                } else {
                    (i + 2) % 3
                };
                f.level = order[j];
            }
            _ => {
                match f.field {
                    FormField::Topic => f.topic.key(k),
                    FormField::Goal => f.goal.key(k),
                    FormField::Level => false,
                };
            }
        }
    }

    fn submit_form(&mut self, fx: &mut Vec<Effect>) {
        let topic = self.form.topic.text.trim().to_string();
        if topic.is_empty() {
            self.form.field = FormField::Topic;
            self.notice = Some("Say what you want to learn first.".into());
            return;
        }
        let goal = self.form.goal.text.trim().to_string();
        let goal = if goal.is_empty() {
            "get comfortable with it".to_string()
        } else {
            goal
        };
        let msg = new_course_message(&topic, &goal, self.form.level);
        self.screen = Screen::Chat;
        self.items.push(ChatItem::User(format!(
            "New course: {topic} ({})",
            level_label(self.form.level)
        )));
        self.send_to_agent(msg, fx);
    }

    fn key_chat(&mut self, k: &KeyEvent, fx: &mut Vec<Effect>) {
        match k.code {
            KeyCode::Esc => self.screen = Screen::Home,
            KeyCode::Tab => self.screen = self.screen.next_view(),
            KeyCode::PageUp => self.chat_scroll += 8,
            KeyCode::PageDown => self.chat_scroll = self.chat_scroll.saturating_sub(8),
            KeyCode::Up if self.ask.as_ref().is_some_and(|a| !a.options.is_empty()) => {
                if let Some(a) = self.ask.as_mut() {
                    a.selected = a.selected.saturating_sub(1);
                }
            }
            KeyCode::Down if self.ask.as_ref().is_some_and(|a| !a.options.is_empty()) => {
                if let Some(a) = self.ask.as_mut() {
                    a.selected = (a.selected + 1).min(a.options.len().saturating_sub(1));
                }
            }
            KeyCode::Char('u') if k.modifiers.contains(KeyModifiers::CONTROL) => {
                self.input.take();
            }
            KeyCode::Enter => self.chat_enter(fx),
            _ => {
                self.input.key(k);
            }
        }
    }

    fn chat_enter(&mut self, fx: &mut Vec<Effect>) {
        let typed = self.input.text.trim().to_string();
        if let Some(ask) = self.ask.as_mut() {
            // Typed text wins over the highlighted option, so "other" answers are possible.
            let answer = if !typed.is_empty() {
                typed
            } else if let Some(o) = ask.options.get(ask.selected) {
                o.clone()
            } else {
                self.notice = Some("Type your answer, then press Enter.".into());
                return;
            };
            if let Some(reply) = ask.reply.take() {
                fx.push(Effect::AnswerAsk(reply, answer.clone()));
            }
            self.ask = None;
            self.input.take();
            self.items.push(ChatItem::User(answer));
            self.chat_scroll = 0;
            return;
        }
        if typed.is_empty() {
            return;
        }
        if self.busy {
            self.notice = Some("The tutor is still working. Ctrl-C stops it.".into());
            return;
        }
        self.input.take();
        self.items.push(ChatItem::User(typed.clone()));
        self.send_to_agent(typed, fx);
    }

    fn scroll_of(&mut self) -> &mut usize {
        match self.screen {
            Screen::Lesson => &mut self.lesson_scroll,
            Screen::Exercise => &mut self.exercise_scroll,
            _ => &mut self.progress_scroll,
        }
    }

    /// Keys shared by the read-only screens. Returns true when handled.
    fn common_view_key(&mut self, k: &KeyEvent) -> bool {
        match k.code {
            KeyCode::Esc | KeyCode::Char('q') => self.screen = Screen::Home,
            KeyCode::Tab => self.screen = self.screen.next_view(),
            KeyCode::Char('c') => self.screen = Screen::Chat,
            KeyCode::Up | KeyCode::Char('k') => {
                let s = self.scroll_of();
                *s = s.saturating_sub(1);
            }
            KeyCode::Down | KeyCode::Char('j') => {
                let s = self.scroll_of();
                *s = s.saturating_add(1);
            }
            KeyCode::PageUp => {
                let s = self.scroll_of();
                *s = s.saturating_sub(10);
            }
            KeyCode::PageDown | KeyCode::Char(' ') => {
                let s = self.scroll_of();
                *s = s.saturating_add(10);
            }
            KeyCode::Home | KeyCode::Char('g') => *self.scroll_of() = 0,
            _ => return false,
        }
        true
    }

    fn key_reader(&mut self, k: &KeyEvent) {
        self.common_view_key(k);
    }

    fn key_exercise(&mut self, k: &KeyEvent, fx: &mut Vec<Effect>) {
        if self.common_view_key(k) {
            return;
        }
        let Some(ex) = self.exercise.as_ref() else {
            return;
        };
        match k.code {
            KeyCode::Char('e') => fx.push(Effect::OpenEditor(ex.workspace.clone())),
            KeyCode::Char('s') => {
                self.notice = Some(SUBMITTING.into());
                fx.push(Effect::Ui(FromUi::Submit {
                    target: AttemptTarget::Exercise { id: ex.exercise.id },
                }));
            }
            KeyCode::Char('h') => {
                if matches!(ex.exercise.task, Task::Code(_) | Task::Written(_)) {
                    fx.push(Effect::Ui(FromUi::RequestHint {
                        exercise: ex.exercise.id,
                    }));
                }
            }
            _ => {}
        }
    }
}

// ───────────── messages to the agent ─────────────

pub fn level_label(l: Level) -> &'static str {
    match l {
        Level::Beginner => "beginner",
        Level::Intermediate => "intermediate",
        Level::Advanced => "advanced",
    }
}

pub fn new_course_message(topic: &str, goal: &str, level: Level) -> String {
    format!(
        "Create a course for me.\nTopic: {topic}\nGoal: {goal}\nLevel: {}\n\nWrite the course outline with the course tool, then call next_action and do what it says.",
        level_label(level)
    )
}

pub fn open_course_message(id: CourseId, title: &str) -> String {
    format!(
        "The learner opened the course \"{title}\" (id {id}). Call next_action for it and do what it says."
    )
}

pub fn tests_summary(t: Option<&TestRun>) -> String {
    match t {
        None => "No automated tests for this answer.".into(),
        Some(t) if t.timed_out => format!(
            "Tests timed out ({} passed, {} failed).",
            t.passed, t.failed
        ),
        Some(t) => format!("Tests: {} passed, {} failed.", t.passed, t.failed),
    }
}

fn target_label(t: &AttemptTarget) -> String {
    match t {
        AttemptTarget::Exercise { id } => format!("exercise {id}"),
        AttemptTarget::ExamItem { exam, index } => format!("exam {exam} item {index}"),
    }
}

/// The turn sent to the agent after a submission. The agent reads the work and grades it; the
/// engine, not the agent, turns that into an outcome.
pub fn submission_message(target: &AttemptTarget, tests: Option<&TestRun>) -> String {
    let t = match tests {
        None => "none (written answer)".to_string(),
        Some(t) if t.timed_out => format!(
            "{} passed, {} failed, and the run timed out",
            t.passed, t.failed
        ),
        Some(t) => format!("{} passed, {} failed", t.passed, t.failed),
    };
    format!(
        "The learner submitted {}; tests: {t}. Call read_workspace and grade_submission.",
        target_label(target)
    )
}

pub fn outcome_label(o: contracts::Outcome) -> &'static str {
    match o {
        contracts::Outcome::Correct => "correct",
        contracts::Outcome::PartiallyCorrect => "partly correct",
        contracts::Outcome::Incorrect => "not yet correct",
        contracts::Outcome::InsufficientEvidence => "not enough evidence",
    }
}

/// Fraction of the way to MASTERED, for the bars.
pub fn mastery_fraction(s: MasteryState) -> f32 {
    match s {
        MasteryState::Unknown => 0.0,
        MasteryState::Introduced => 0.2,
        MasteryState::Developing => 0.45,
        MasteryState::Proficient => 0.75,
        MasteryState::Mastered => 1.0,
        MasteryState::Regressed => 0.3,
    }
}

pub fn mastery_label(s: MasteryState) -> &'static str {
    match s {
        MasteryState::Unknown => "new",
        MasteryState::Introduced => "introduced",
        MasteryState::Developing => "developing",
        MasteryState::Proficient => "proficient",
        MasteryState::Mastered => "mastered",
        MasteryState::Regressed => "regressed",
    }
}

pub fn bar(frac: f32, width: usize) -> String {
    let filled = ((frac.clamp(0.0, 1.0) * width as f32).round() as usize).min(width);
    format!("{}{}", "█".repeat(filled), "░".repeat(width - filled))
}

#[cfg(test)]
mod tests {
    use super::*;
    use ratatui::crossterm::event::KeyEventState;

    fn key(code: KeyCode) -> Msg {
        Msg::Key(KeyEvent {
            code,
            modifiers: KeyModifiers::NONE,
            kind: KeyEventKind::Press,
            state: KeyEventState::NONE,
        })
    }

    fn ctrl(c: char) -> Msg {
        Msg::Key(KeyEvent {
            code: KeyCode::Char(c),
            modifiers: KeyModifiers::CONTROL,
            kind: KeyEventKind::Press,
            state: KeyEventState::NONE,
        })
    }

    fn choices() -> Vec<AgentChoice> {
        vec![
            AgentChoice {
                kind: AgentKind::Claude,
                available: false,
                detail: "`claude` not found on PATH".into(),
            },
            AgentChoice {
                kind: AgentKind::Demo,
                available: true,
                detail: "scripted".into(),
            },
        ]
    }

    fn ready_app() -> App {
        let mut app = App::new(choices(), None);
        app.update(key(KeyCode::Enter));
        app.update(Msg::AgentReady(AgentKind::Demo));
        app
    }

    fn type_text(app: &mut App, s: &str) {
        for c in s.chars() {
            app.update(key(KeyCode::Char(c)));
        }
    }

    #[test]
    fn picker_starts_on_remembered_or_first_available_and_refuses_missing() {
        let app = App::new(choices(), Some(AgentKind::Claude));
        assert_eq!(app.picker_sel, 1, "unavailable remembered agent falls back");
        let mut app = App::new(choices(), None);
        app.picker_sel = 0;
        let fx = app.update(key(KeyCode::Enter));
        assert!(fx.is_empty());
        assert_eq!(app.screen, Screen::Picker);
        assert!(
            app.notice
                .as_deref()
                .is_some_and(|n| n.contains("not found"))
        );
    }

    #[test]
    fn choosing_an_agent_starts_it_and_goes_home() {
        let mut app = App::new(choices(), None);
        let fx = app.update(key(KeyCode::Enter));
        assert!(matches!(
            fx.as_slice(),
            [Effect::StartAgent(AgentKind::Demo)]
        ));
        assert_eq!(app.screen, Screen::Home);
        assert_eq!(app.agent, AgentState::Starting(AgentKind::Demo));
        app.update(Msg::AgentStartFailed("boom".into()));
        assert_eq!(app.screen, Screen::Picker);
    }

    #[test]
    fn new_course_form_validates_and_sends_a_request() {
        let mut app = ready_app();
        app.update(key(KeyCode::Char('n')));
        assert_eq!(app.screen, Screen::NewCourse);
        // Empty topic is refused.
        for _ in 0..3 {
            app.update(key(KeyCode::Enter));
        }
        assert_eq!(app.screen, Screen::NewCourse);
        assert_eq!(app.form.field, FormField::Topic);
        type_text(&mut app, "Rust ownership");
        app.update(key(KeyCode::Enter));
        type_text(&mut app, "read other people's code");
        app.update(key(KeyCode::Enter));
        app.update(key(KeyCode::Right));
        assert_eq!(app.form.level, Level::Intermediate);
        let fx = app.update(key(KeyCode::Enter));
        match fx.as_slice() {
            [Effect::SendAgent(m)] => {
                assert!(m.contains("Topic: Rust ownership"));
                assert!(m.contains("Goal: read other people's code"));
                assert!(m.contains("Level: intermediate"));
            }
            other => panic!("unexpected effects: {other:?}"),
        }
        assert_eq!(app.screen, Screen::Chat);
        assert!(app.busy);
    }

    #[test]
    fn streamed_text_accumulates_and_tool_calls_update_in_place() {
        let mut app = ready_app();
        app.update(Msg::Agent(AgentEvent::Text {
            delta: "Hel".into(),
        }));
        app.update(Msg::Agent(AgentEvent::Text { delta: "lo".into() }));
        app.update(Msg::Agent(AgentEvent::ToolCall {
            id: "1".into(),
            title: "next_action".into(),
            status: ToolStatus::Running,
        }));
        app.update(Msg::Agent(AgentEvent::ToolCall {
            id: "1".into(),
            title: "next_action".into(),
            status: ToolStatus::Completed,
        }));
        app.update(Msg::Agent(AgentEvent::Text {
            delta: "More".into(),
        }));
        assert_eq!(app.items.len(), 3);
        assert!(matches!(&app.items[0], ChatItem::Agent(s) if s == "Hello"));
        assert!(matches!(
            &app.items[1],
            ChatItem::Tool {
                status: ToolStatus::Completed,
                ..
            }
        ));
        assert!(matches!(&app.items[2], ChatItem::Agent(s) if s == "More"));
    }

    #[test]
    fn busy_chat_refuses_a_second_message_and_ctrl_c_cancels() {
        let mut app = ready_app();
        app.update(key(KeyCode::Char('c')));
        type_text(&mut app, "hi");
        let fx = app.update(key(KeyCode::Enter));
        assert!(matches!(fx.as_slice(), [Effect::SendAgent(m)] if m == "hi"));
        type_text(&mut app, "again");
        assert!(app.update(key(KeyCode::Enter)).is_empty());
        assert_eq!(app.input.text, "again", "draft kept while busy");
        let fx = app.update(ctrl('c'));
        assert!(matches!(fx.as_slice(), [Effect::CancelAgent]));
        app.update(Msg::Agent(AgentEvent::TurnEnded {
            stop_reason: "cancelled".into(),
            cost_usd: Some(0.5),
        }));
        assert!(!app.busy);
        assert!((app.cost_usd - 0.5).abs() < 1e-9);
        assert!(matches!(app.update(ctrl('c')).as_slice(), [Effect::Quit]));
    }

    #[test]
    fn ask_answers_with_selected_option_or_typed_text() {
        let mut app = ready_app();
        let (tx, mut rx) = oneshot::channel();
        app.update(Msg::Ask {
            question: "Ready?".into(),
            options: vec!["Yes".into(), "No".into()],
            reply: tx,
        });
        assert_eq!(app.screen, Screen::Chat);
        app.update(key(KeyCode::Down));
        let fx = app.update(key(KeyCode::Enter));
        match fx.into_iter().next() {
            Some(Effect::AnswerAsk(reply, ans)) => {
                assert_eq!(ans, "No");
                assert!(reply.send(ans).is_ok());
            }
            other => panic!("unexpected: {other:?}"),
        }
        assert_eq!(rx.try_recv().ok().as_deref(), Some("No"));
        assert!(app.ask.is_none());

        let (tx, _rx) = oneshot::channel();
        app.update(Msg::Ask {
            question: "Why?".into(),
            options: vec![],
            reply: tx,
        });
        type_text(&mut app, "because");
        let fx = app.update(key(KeyCode::Enter));
        assert!(matches!(fx.as_slice(), [Effect::AnswerAsk(_, a)] if a == "because"));
    }

    #[test]
    fn submission_turn_matches_the_agreed_wording() {
        let id = contracts::ExerciseId::new();
        let msg = submission_message(
            &AttemptTarget::Exercise { id },
            Some(&TestRun {
                passed: 3,
                failed: 1,
                timed_out: false,
                output: String::new(),
            }),
        );
        assert_eq!(
            msg,
            format!(
                "The learner submitted exercise {id}; tests: 3 passed, 1 failed. Call read_workspace and grade_submission."
            )
        );
        let w = submission_message(&AttemptTarget::Exercise { id }, None);
        assert!(w.contains("tests: none"));
    }

    #[test]
    fn submitted_event_prompts_the_agent_and_queues_if_busy() {
        let mut app = ready_app();
        let id = contracts::ExerciseId::new();
        let t = || Msg::Submitted {
            target: AttemptTarget::Exercise { id },
            tests: Some(TestRun {
                passed: 1,
                failed: 0,
                timed_out: false,
                output: String::new(),
            }),
        };
        let fx = app.update(t());
        assert!(
            matches!(fx.as_slice(), [Effect::SendAgent(m)] if m.contains("read_workspace and grade_submission"))
        );
        // A second one while the agent is busy waits for the turn to end.
        assert!(app.update(t()).is_empty());
        let fx = app.update(Msg::Agent(AgentEvent::TurnEnded {
            stop_reason: "end_turn".into(),
            cost_usd: None,
        }));
        assert!(matches!(fx.as_slice(), [Effect::SendAgent(_)]));
    }

    #[test]
    fn a_note_never_splits_a_streamed_agent_message() {
        let mut app = ready_app();
        app.update(Msg::Agent(AgentEvent::Text {
            delta: "Your course is ".into(),
        }));
        app.update(Msg::CourseReady(contracts::CourseId::new()));
        app.update(Msg::Agent(AgentEvent::Text {
            delta: "ready to go.".into(),
        }));
        assert_eq!(app.items.len(), 2, "items: {:?}", app.items);
        assert!(matches!(&app.items[0], ChatItem::Agent(s) if s == "Your course is ready to go."));
        assert!(matches!(&app.items[1], ChatItem::Note(n) if n == "Course created."));
        // After the turn ends, the next turn's text starts a new block below the note.
        app.update(Msg::Agent(AgentEvent::TurnEnded {
            stop_reason: "end_turn".into(),
            cost_usd: None,
        }));
        app.update(Msg::Agent(AgentEvent::Text {
            delta: "Next".into(),
        }));
        assert_eq!(app.items.len(), 3);
        assert!(matches!(&app.items[2], ChatItem::Agent(s) if s == "Next"));
    }

    fn graded_attempt(id: contracts::ExerciseId) -> Attempt {
        Attempt {
            id: contracts::AttemptId::new(),
            target: AttemptTarget::Exercise { id },
            concept: contracts::ConceptId::new(),
            mode: contracts::GradingMode::Learning,
            submitted_at: time::OffsetDateTime::UNIX_EPOCH,
            hints_used: 0,
            tests: None,
            judgement: None,
            outcome: contracts::Outcome::Correct,
        }
    }

    #[test]
    fn submitting_notice_clears_when_the_result_arrives() {
        let submit = |app: &mut App| {
            let ex = demo_exercise();
            let id = ex.id;
            app.update(Msg::ExerciseLoaded {
                exercise: Box::new(ex),
                workspace: PathBuf::from("/tmp/ws"),
            });
            app.update(key(KeyCode::Char('s')));
            assert_eq!(app.notice.as_deref(), Some("Submitting..."));
            id
        };
        // Submitted clears it.
        let mut app = ready_app();
        let id = submit(&mut app);
        app.update(Msg::Submitted {
            target: AttemptTarget::Exercise { id },
            tests: None,
        });
        assert_ne!(app.notice.as_deref(), Some("Submitting..."));
        // A grade clears it.
        let mut app = ready_app();
        let id = submit(&mut app);
        app.update(Msg::GradedLoaded(Box::new(graded_attempt(id))));
        assert_ne!(app.notice.as_deref(), Some("Submitting..."));
        // A rejected submission clears it.
        let mut app = ready_app();
        submit(&mut app);
        app.update(Msg::Rejected {
            what: "submission".into(),
            reason: "no files".into(),
        });
        assert_ne!(app.notice.as_deref(), Some("Submitting..."));
    }

    #[test]
    fn exercise_keys_emit_ui_and_editor_effects() {
        let mut app = ready_app();
        let ex = demo_exercise();
        let id = ex.id;
        app.update(Msg::ExerciseLoaded {
            exercise: Box::new(ex),
            workspace: PathBuf::from("/tmp/ws"),
        });
        assert_eq!(app.screen, Screen::Exercise);
        let fx = app.update(key(KeyCode::Char('s')));
        assert!(
            matches!(fx.as_slice(), [Effect::Ui(FromUi::Submit { target: AttemptTarget::Exercise { id: i } })] if *i == id)
        );
        let fx = app.update(key(KeyCode::Char('h')));
        assert!(
            matches!(fx.as_slice(), [Effect::Ui(FromUi::RequestHint { exercise })] if *exercise == id)
        );
        let fx = app.update(key(KeyCode::Char('e')));
        assert!(matches!(fx.as_slice(), [Effect::OpenEditor(p)] if p == &PathBuf::from("/tmp/ws")));
        app.update(Msg::Hint {
            level: 1,
            text: "think".into(),
        });
        assert_eq!(app.exercise.as_ref().map(|e| e.hints.len()), Some(1));
    }

    #[test]
    fn tab_cycles_views_and_esc_goes_home() {
        let mut app = ready_app();
        app.update(key(KeyCode::Char('c')));
        let mut seen = vec![app.screen];
        for _ in 0..4 {
            app.update(key(KeyCode::Tab));
            seen.push(app.screen);
        }
        assert_eq!(
            seen,
            vec![
                Screen::Chat,
                Screen::Lesson,
                Screen::Exercise,
                Screen::Progress,
                Screen::Chat
            ]
        );
        app.update(key(KeyCode::Esc));
        assert_eq!(app.screen, Screen::Home);
    }

    #[test]
    fn input_edits_by_character() {
        let mut i = Input::default();
        for c in "héllo".chars() {
            i.insert(c);
        }
        i.left();
        i.left();
        i.backspace();
        assert_eq!(i.text, "hélo");
        i.delete();
        assert_eq!(i.text, "héo");
        assert_eq!(i.take(), "héo");
        assert_eq!(i.cursor, 0);
    }

    #[test]
    fn mastery_bar_scales() {
        assert_eq!(bar(0.0, 4), "░░░░");
        assert_eq!(bar(1.0, 4), "████");
        assert_eq!(
            bar(mastery_fraction(MasteryState::Proficient), 8),
            "██████░░"
        );
    }

    pub fn demo_exercise() -> Exercise {
        let world = crate::fake::FakeWorld::new();
        let dir = std::env::temp_dir().join(format!("tutorio-state-test-{}", uuid::Uuid::new_v4()));
        let (tx, _rx) = tokio::sync::mpsc::unbounded_channel();
        world.attach(dir, tx);
        let concept = world
            .create_course(contracts::CourseRequest {
                topic: "t".into(),
                goal: "g".into(),
                level: Level::Beginner,
            })
            .map(|c| c.concepts[0].id)
            .unwrap_or_default();
        match world.create_exercise(concept, contracts::ExerciseRole::Practice) {
            Ok((e, _)) => e,
            Err(e) => panic!("fake exercise: {e}"),
        }
    }
}

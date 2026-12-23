//! A scripted tutor for `AgentKind::Demo`. It needs no CLI and spends nothing, yet it is a real
//! MCP client: it drives the real tool server (crate `tools`) with canned content, so courses,
//! attempts and mastery persist exactly as with any other agent. It sends only `AgentEvent`s;
//! everything the learner sees on screen comes from the tools themselves.

use std::sync::mpsc::{Sender, channel};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::Duration;

use contracts::{
    AgentDriver, AgentEvent, AgentKind, AgentSession, ContractError, DriverConfig, NextAction,
    ToolStatus,
};
use rmcp::ServiceExt;
use rmcp::model::{CallToolRequestParams, ClientConfig, ContentBlock};
use rmcp::service::{RoleClient, RunningService};
use rmcp::transport::StreamableHttpClientTransport;
use rmcp::transport::streamable_http_client::StreamableHttpClientTransportConfig;
use serde_json::{Value, json};
use tokio::sync::mpsc::UnboundedSender;
use tokio_util::sync::CancellationToken;

use crate::demo_content::{self, CONCEPTS};

pub struct DemoDriver {
    pace: Duration,
}

impl DemoDriver {
    pub fn new() -> Self {
        Self {
            pace: Duration::from_millis(18),
        }
    }

    /// Delay between streamed chunks; zero in tests.
    pub fn with_pace(mut self, pace: Duration) -> Self {
        self.pace = pace;
        self
    }
}

impl Default for DemoDriver {
    fn default() -> Self {
        Self::new()
    }
}

enum Cmd {
    Say(String, CancellationToken),
    Stop,
}

struct DemoSession {
    tx: Sender<Cmd>,
    /// Cancelled on shutdown; every turn's token is a child of it.
    closed: CancellationToken,
    turn: Arc<Mutex<CancellationToken>>,
    join: Option<JoinHandle<()>>,
}

impl AgentSession for DemoSession {
    fn send(&mut self, text: String) -> Result<(), ContractError> {
        let token = self.closed.child_token();
        if let Ok(mut t) = self.turn.lock() {
            *t = token.clone();
        }
        self.tx
            .send(Cmd::Say(text, token))
            .map_err(|_| ContractError::Io("the demo session has ended".into()))
    }

    fn cancel(&mut self) -> Result<(), ContractError> {
        if let Ok(t) = self.turn.lock() {
            t.cancel();
        }
        Ok(())
    }

    fn shutdown(&mut self) {
        self.closed.cancel();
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

type Client = RunningService<RoleClient, ClientConfig>;

async fn connect(config: &DriverConfig) -> Result<Client, String> {
    let transport = StreamableHttpClientTransport::from_config(
        StreamableHttpClientTransportConfig::with_uri(config.mcp.url.clone())
            .auth_header(config.mcp.bearer_token.clone()),
    );
    ClientConfig::default()
        .serve(transport)
        .await
        .map_err(|e| format!("the demo tutor could not reach the tools: {e}"))
}

impl AgentDriver for DemoDriver {
    fn kind(&self) -> AgentKind {
        AgentKind::Demo
    }

    fn start(
        &self,
        config: DriverConfig,
        events: UnboundedSender<AgentEvent>,
    ) -> Result<Box<dyn AgentSession>, ContractError> {
        let (tx, rx) = channel::<Cmd>();
        let closed = CancellationToken::new();
        let turn = Arc::new(Mutex::new(closed.child_token()));
        let pace = self.pace;
        let thread_closed = closed.clone();
        let join = std::thread::Builder::new()
            .name("demo-agent".into())
            .spawn(move || {
                let rt = match tokio::runtime::Builder::new_current_thread()
                    .enable_all()
                    .build()
                {
                    Ok(rt) => rt,
                    Err(e) => {
                        let _ = events.send(AgentEvent::Failed {
                            message: format!("the demo tutor could not start: {e}"),
                        });
                        return;
                    }
                };
                let client = rt.block_on(async {
                    tokio::select! {
                        c = connect(&config) => Some(c),
                        () = thread_closed.cancelled() => None,
                    }
                });
                let client = match client {
                    None => return,
                    Some(Err(message)) => {
                        let _ = events.send(AgentEvent::Failed { message });
                        return;
                    }
                    Some(Ok(c)) => c,
                };
                let mut script = Script {
                    client,
                    events,
                    pace,
                    cancel: thread_closed.child_token(),
                    course: None,
                    next_tool: 0,
                };
                script.emit(AgentEvent::Started {
                    session_id: "demo".into(),
                });
                while let Ok(Cmd::Say(text, token)) = rx.recv() {
                    script.cancel = token;
                    let ev = match rt.block_on(script.handle(&text)) {
                        Ok(()) => AgentEvent::TurnEnded {
                            stop_reason: "end_turn".into(),
                            cost_usd: None,
                        },
                        Err(Stop::Cancelled) => AgentEvent::TurnEnded {
                            stop_reason: "cancelled".into(),
                            cost_usd: None,
                        },
                        Err(Stop::Failed(m)) => AgentEvent::Failed { message: m },
                    };
                    script.emit(ev);
                    if thread_closed.is_cancelled() {
                        break;
                    }
                }
                let Script { client, .. } = script;
                rt.block_on(async {
                    let _ = tokio::time::timeout(Duration::from_secs(1), client.cancel()).await;
                });
            })
            .map_err(|e| ContractError::Io(format!("could not start the demo agent: {e}")))?;
        Ok(Box::new(DemoSession {
            tx,
            closed,
            turn,
            join: Some(join),
        }))
    }
}

enum Stop {
    Cancelled,
    Failed(String),
}

type Step = Result<(), Stop>;

/// A tool's reply: whether it was an error, and its JSON (or `{"text": ...}` if not JSON).
struct Reply {
    error: bool,
    text: String,
    json: Value,
}

struct Script {
    client: Client,
    events: UnboundedSender<AgentEvent>,
    pace: Duration,
    cancel: CancellationToken,
    course: Option<String>,
    next_tool: u32,
}

fn id_in(text: &str) -> Option<String> {
    text.split(|c: char| !(c.is_ascii_hexdigit() || c == '-'))
        .find(|w| uuid::Uuid::parse_str(w).is_ok() && w.len() == 36)
        .map(str::to_string)
}

impl Script {
    fn emit(&self, e: AgentEvent) {
        // A closed receiver means the app is exiting.
        let _ = self.events.send(e);
    }

    fn check(&self) -> Step {
        if self.cancel.is_cancelled() {
            Err(Stop::Cancelled)
        } else {
            Ok(())
        }
    }

    async fn pause(&self) -> Step {
        if !self.pace.is_zero() {
            tokio::select! {
                () = tokio::time::sleep(self.pace) => {}
                () = self.cancel.cancelled() => return Err(Stop::Cancelled),
            }
        }
        Ok(())
    }

    /// Stream text a few words at a time, like a model would.
    async fn say(&self, text: &str) -> Step {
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
                self.pause().await?;
            }
        }
        if !chunk.is_empty() {
            self.check()?;
            self.emit(AgentEvent::Text { delta: chunk });
        }
        Ok(())
    }

    /// Call a tool on the real server, raced against cancellation so shutdown never hangs.
    async fn call(&mut self, name: &'static str, args: Value) -> Result<Reply, Stop> {
        self.check()?;
        self.next_tool += 1;
        let id = format!("demo-{}", self.next_tool);
        self.emit(AgentEvent::ToolCall {
            id: id.clone(),
            title: name.into(),
            status: ToolStatus::Running,
        });
        let Value::Object(map) = args else {
            return Err(Stop::Failed(format!("{name}: arguments must be an object")));
        };
        let params = CallToolRequestParams::new(name).with_arguments(map);
        let result = tokio::select! {
            r = self.client.call_tool(params) => r,
            () = self.cancel.cancelled() => {
                self.emit(AgentEvent::ToolCall { id, title: name.into(), status: ToolStatus::Failed });
                return Err(Stop::Cancelled);
            }
        };
        let r = match result {
            Ok(r) => r,
            Err(e) => {
                self.emit(AgentEvent::ToolCall {
                    id,
                    title: name.into(),
                    status: ToolStatus::Failed,
                });
                return Err(Stop::Failed(format!("{name}: {e}")));
            }
        };
        let error = r.is_error == Some(true);
        let text = r
            .content
            .iter()
            .filter_map(|c| match c {
                ContentBlock::Text(t) => Some(t.text.clone()),
                _ => None,
            })
            .collect::<Vec<_>>()
            .join("\n");
        self.emit(AgentEvent::ToolCall {
            id,
            title: name.into(),
            status: if error {
                ToolStatus::Failed
            } else {
                ToolStatus::Completed
            },
        });
        let json = serde_json::from_str(&text).unwrap_or_else(|_| json!({ "text": text }));
        Ok(Reply { error, text, json })
    }

    /// `call`, treating a tool error as the end of the turn.
    async fn ok(&mut self, name: &'static str, args: Value) -> Result<Value, Stop> {
        let r = self.call(name, args).await?;
        if r.error {
            return Err(Stop::Failed(format!("{name} failed: {}", r.text)));
        }
        Ok(r.json)
    }

    async fn handle(&mut self, text: &str) -> Step {
        let lower = text.to_lowercase();
        if text.contains("Create a course") {
            return self.new_course(text).await;
        }
        if text.contains("opened the course") {
            self.course = id_in(text);
            return self.drive().await;
        }
        if text.contains("learner submitted") {
            return self.grade_pending().await;
        }
        if self.course.is_some()
            && ["next", "ready", "continue", "yes", "go on"]
                .iter()
                .any(|w| lower.contains(w))
        {
            return self.drive().await;
        }
        self.say(
            "This is the **demo tutor**: it follows a fixed script and cannot answer free-form questions. Start a course from the home screen, or say `next` to continue the one you have.\n",
        )
        .await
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

    async fn new_course(&mut self, text: &str) -> Step {
        let topic = Self::field(text, "Topic:");
        let goal = Self::field(text, "Goal:");
        let level = match Self::field(text, "Level:").to_lowercase().as_str() {
            "advanced" => "advanced",
            "intermediate" => "intermediate",
            _ => "beginner",
        };
        let topic = if topic.is_empty() {
            "Functions".to_string()
        } else {
            topic
        };
        let goal = if goal.is_empty() {
            "write and combine small functions".to_string()
        } else {
            goal
        };
        self.say(&format!("Great, I will build a short course on **{topic}**. (Demo mode: the content is canned, but every screen is real.)\n\n")).await?;
        let out = self
            .ok(
                "create_course_outline",
                demo_content::outline_args(&topic, &goal, level),
            )
            .await?;
        self.course = out["course_id"].as_str().map(str::to_string);
        let n = out["concepts"].as_array().map_or(0, Vec::len);
        self.say(&format!("Course ready with {n} concepts.\n\n"))
            .await?;
        self.drive().await
    }

    /// Do what `next_action` says, for as long as it needs no learner input.
    async fn drive(&mut self) -> Step {
        let Some(course) = self.course.clone() else {
            return self
                .say("There is no course yet. Create one from the home screen first.\n")
                .await;
        };
        for _ in 0..8 {
            let next = self
                .ok("next_action", json!({ "course_id": course }))
                .await?;
            if let Some(target) = next["pending_submissions"]
                .as_array()
                .and_then(|p| p.first())
                .cloned()
            {
                return self.grade(target).await;
            }
            let instruction = next["instruction"].as_str().unwrap_or_default().to_string();
            if next["waiting_on_learner"] == true {
                return self
                    .say("Your exercise is ready and waiting on the Exercise screen. Edit the file, then press `s` to submit.\n")
                    .await;
            }
            let action: NextAction = serde_json::from_value(next["next_action"].clone())
                .map_err(|e| Stop::Failed(format!("next_action: {e}")))?;
            let idx = demo_content::concept_named_in(&instruction);
            match action {
                NextAction::Teach { concept } => {
                    if !self.teach(concept, idx).await? {
                        return Ok(());
                    }
                }
                NextAction::Reteach {
                    concept,
                    misconception,
                } => {
                    self.say("You seem to hold a common mix-up, so here is a short re-teach.\n\n")
                        .await?;
                    let c = &CONCEPTS[idx];
                    self.ok(
                        "write_lesson",
                        json!({
                            "concept_id": concept,
                            "title": format!("{}: another look", c.title),
                            "body_markdown": format!("Watch out for this: *{misconception}*.\n\n{}", c.lesson),
                            "reteach_of": misconception,
                        }),
                    )
                    .await?;
                    self.ok(
                        "resolve_misconception",
                        json!({ "concept_id": concept, "misconception": misconception }),
                    )
                    .await?;
                }
                NextAction::Practice { concept } => {
                    return self.set_exercise(concept, idx, "practice").await;
                }
                NextAction::Transfer { concept } => {
                    return self.set_exercise(concept, idx, "transfer").await;
                }
                NextAction::Review { concept } => {
                    return self.set_exercise(concept, idx, "review").await;
                }
                NextAction::Exam { .. } => {
                    return self
                        .say("Every concept is proficient. An exam is due, but the demo does not script exams; check the Progress screen.\n")
                        .await;
                }
                NextAction::Complete => {
                    return self.say("You have finished the demo course: every concept is proficient. Check the Progress screen.\n").await;
                }
            }
        }
        Ok(())
    }

    /// Write the lesson, then ask whether to go on. False when the learner wants to stop here.
    async fn teach(&mut self, concept: contracts::ConceptId, idx: usize) -> Result<bool, Stop> {
        let c = &CONCEPTS[idx];
        self.say("Next up is a new idea, so I will write you a lesson.\n\n")
            .await?;
        self.ok(
            "write_lesson",
            json!({ "concept_id": concept, "title": c.title, "body_markdown": format!("# {}\n\n{}", c.title, c.lesson) }),
        )
        .await?;
        self.say("The lesson is on your Lesson screen (press Tab to flip through screens).\n\n")
            .await?;
        let r = self
            .call(
                "ask_learner",
                json!({
                    "question": "Ready for an exercise?",
                    "options": ["Yes, give me an exercise", "Explain it another way"],
                }),
            )
            .await?;
        if r.error {
            // The learner closed the question; wait for them.
            return Ok(false);
        }
        let answer = r.json["answer"].as_str().unwrap_or_default().to_lowercase();
        if !answer.starts_with("yes") {
            self.say("Think of a function as a vending machine: coins in (parameters), snack out (return value). The machine does not *show* you the snack, it *hands it over*, which is the difference between `return` and `print`.\n\nSay `next` when you want the exercise.\n").await?;
            return Ok(false);
        }
        Ok(true)
    }

    async fn set_exercise(
        &mut self,
        concept: contracts::ConceptId,
        idx: usize,
        role: &str,
    ) -> Step {
        self.say("Time to practise. I am setting you an exercise; the tools check it before you see it.\n\n").await?;
        let ex = demo_content::exercise(idx, role);
        let r = self
            .call(
                "create_exercise",
                demo_content::exercise_args(&concept.to_string(), role, ex),
            )
            .await?;
        if r.error || r.json["status"] != "accepted" {
            return self
                .say(&format!(
                    "The exercise did not pass verification, so you will not see it:\n\n{}\n",
                    r.text
                ))
                .await;
        }
        self.say("Edit the file in your editor (press `e` on the Exercise screen), then press `s` to submit. `h` gives a hint.\n").await
    }

    async fn grade_pending(&mut self) -> Step {
        let Some(course) = self.course.clone() else {
            return self
                .say("I cannot see which course this is; open it from the home screen.\n")
                .await;
        };
        let next = self
            .ok("next_action", json!({ "course_id": course }))
            .await?;
        match next["pending_submissions"]
            .as_array()
            .and_then(|p| p.first())
            .cloned()
        {
            Some(target) => self.grade(target).await,
            None => self.say("There is nothing waiting to be graded.\n").await,
        }
    }

    async fn grade(&mut self, target: Value) -> Step {
        self.say("Let me look at your work.\n\n").await?;
        let read_args = match target["kind"].as_str() {
            Some("exam_item") => json!({ "exam_id": target["exam"], "index": target["index"] }),
            _ => json!({ "exercise_id": target["id"] }),
        };
        let read = self.ok("read_workspace", read_args).await?;
        let tests = &read["pending_submission"]["tests"];
        let passed = tests["failed"].as_u64() == Some(0)
            && tests["passed"].as_u64().unwrap_or(0) > 0
            && tests["timed_out"] != true;
        let feedback = if passed {
            "Every hidden test passes: the function returns exactly what was asked."
        } else {
            "Some hidden tests still fail. Check that the function **returns** the value rather than printing it, and that it matches the task exactly."
        };
        let g = self
            .ok(
                "grade_submission",
                json!({
                    "target": target,
                    "judgement": { "judgements": [], "confidence": 0.9, "feedback_markdown": feedback },
                }),
            )
            .await?;
        self.say(&format!("{feedback}\n\n")).await?;
        if g["outcome"] == "correct" {
            self.say("Say `next` when you are ready to continue.\n")
                .await
        } else {
            self.say("Edit the file and submit again; ask for a hint with `h` if you are stuck.\n")
                .await
        }
    }
}

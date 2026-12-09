//! The chat agent's Tutorio tools (K-004, D-40): a stdio MCP server started as `--study-tools <context> <receipts>`.
//! It reads a snapshot of one course written by the desktop before the run, and `propose_setup` only writes a
//! receipt: the desktop turns it into a pending card that the learner confirms. Nothing here touches study data.

use std::io::{self, BufRead, Write};
use std::path::{Path, PathBuf};

use serde_json::{Value, json};

use crate::acp_server::{read_frame, write_frame};
use crate::authoring::{cap_text_blocks, protocol, rejected};
use crate::run_events::CallLog;

/// The snapshot file's fixed name; like the receipts file it must sit inside the temp dir.
pub const CONTEXT_FILE: &str = "tutorio-study-context.json";
pub const RECEIPTS_FILE: &str = "tutorio-authoring-receipts.jsonl";
/// Beside the context file: one line per tool call as it starts and ends (K-003), followed by the desktop while the
/// run works so every CLI shows the same plain-language steps. Only the tool name and state are written; the desktop
/// turns them into learner text with `step_text`.
pub const STEPS_FILE: &str = "tutorio-study-steps.jsonl";
/// The tool argument that tells a lead CLI run to serve these tools, followed by the context file's path.
pub const TOOL_PREFIX: &str = "study:";
/// The card kind a `propose_setup` receipt becomes.
pub const SETUP_KIND: &str = "setup";
/// The card kind a `propose_diagnostic` receipt becomes (K-005).
pub const DIAGNOSTIC_KIND: &str = "diagnostic";
/// The card kind a `show_plan` receipt becomes (K-006): shown at once, with nothing to confirm.
pub const PLAN_KIND: &str = "plan";
/// The card kind a `propose_session` receipt becomes (K-007): today's session, practice on a topic, or a mock.
pub const SESSION_KIND: &str = "session";

const TOOLS: [(&str, &str); 7] = [
    ("read_course", "Read the learner's course: topic, exam date, target score and roadmap concepts."),
    ("read_goal", "Read the learner's goal: exam date, target score and grade, preparedness and weekly study hours."),
    ("read_readiness", "Read the learner's readiness: coverage of the roadmap and how many concepts they have covered."),
    (
        "propose_setup",
        "Propose a goal setup for the learner to confirm in Tutorio. Nothing changes until they confirm it. \
         exam_date is optional (YYYY-MM-DD); target_percent 1-100; preparedness 1 (not ready) to 5 (fully ready); \
         hours_per_week 1-80.",
    ),
    (
        "propose_diagnostic",
        "Propose a diagnostic for the learner to take in Tutorio. Nothing starts until they confirm it. concepts is an \
         optional list of concept titles from the course's diagnostics; leave it out for every diagnostic not yet taken.",
    ),
    (
        "show_plan",
        "Show the learner where they stand and a plan for their week, computed by Tutorio: measured readiness against \
         their self-rating and target, mastery per topic, and study sessions that fit their weekly hours. Read-only; \
         it opens as a card in Tutorio. Explain it in plain words; do not invent other numbers.",
    ),
    (
        "propose_session",
        "Propose a study session for the learner to start in Tutorio. Nothing starts until they confirm it. kind is \
         \"today\" (the first session of their week plan), \"practice\" (needs topic, a concept title from the course) \
         or \"mock\" (a timed mock: the topic's concept mock, or the whole-course mock when topic is left out).",
    ),
];

const SETUP_KEYS: [&str; 4] = ["exam_date", "target_percent", "preparedness", "hours_per_week"];

/// A path from the command line or environment, kept only when it is inside the temp dir and has the expected name.
fn temp_path(raw: Option<std::ffi::OsString>, name: &str) -> Option<PathBuf> {
    let path = std::fs::canonicalize(raw.filter(|arg| !arg.is_empty())?).ok()?;
    let temp = std::fs::canonicalize(std::env::temp_dir()).ok()?;
    (path.starts_with(temp) && path.file_name()? == name).then_some(path)
}

pub fn run() -> io::Result<()> {
    let context_path = temp_path(std::env::args_os().nth(2), CONTEXT_FILE);
    let mut steps = context_path
        .as_ref()
        .and_then(|path| std::fs::OpenOptions::new().append(true).open(path.with_file_name(STEPS_FILE)).ok());
    let context = context_path
        .and_then(|path| std::fs::read(path).ok())
        .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
        .unwrap_or(Value::Null);
    let mut sink = temp_path(std::env::args_os().nth(3), RECEIPTS_FILE)
        .and_then(|path| std::fs::OpenOptions::new().append(true).open(path).ok());
    let mut events_file = temp_path(std::env::var_os("TUTORIO_RUN_EVENTS"), "tutorio-run-events.jsonl")
        .and_then(|path| std::fs::OpenOptions::new().append(true).open(path).ok());
    let mut call_log = events_file.as_mut().map(|file| CallLog::new(file, std::env::var("TUTORIO_RUN_PARENT").ok()));
    serve(
        io::stdin().lock(),
        io::stdout().lock(),
        sink.as_mut().map(|file| file as &mut dyn Write),
        steps.as_mut().map(|file| file as &mut dyn Write),
        &context,
        call_log.as_mut(),
    )
}

/// The learner-facing title and detail for one study tool call. Never the tool's name or arguments: a tool this
/// version does not know gets a generic line.
pub fn step_text(tool: &str, course_title: Option<&str>) -> (String, String) {
    let (title, detail) = match tool {
        "read_course" => ("Read your course", course_title.map(course_label).unwrap_or_default()),
        "read_goal" => ("Checked your goal", "Exam date, target and study hours".to_owned()),
        "read_readiness" => ("Checked your readiness", "How much of the course you have covered".to_owned()),
        "propose_setup" => ("Proposed a setup", "Sent to you to confirm".to_owned()),
        "propose_diagnostic" => ("Proposed a diagnostic", "Sent to you to confirm".to_owned()),
        "show_plan" => ("Drafted your week", "Where you stand and what to study".to_owned()),
        "propose_session" => ("Proposed a study session", "Sent to you to start".to_owned()),
        _ => ("Used a Tutorio tool", String::new()),
    };
    (title.to_owned(), detail)
}

/// A course's short label: its code ("STA111") when the title starts with one, otherwise the title.
fn course_label(title: &str) -> String {
    let title = title.trim();
    let first = title.split_whitespace().next().unwrap_or("");
    let code = first.chars().any(|c| c.is_ascii_digit()) && first.chars().any(char::is_alphabetic);
    if code { first.to_owned() } else { title.to_owned() }
}

/// One line of the steps file.
fn write_step(steps: &mut Option<&mut dyn Write>, call: u32, tool: &str, state: &str) {
    if let Some(out) = steps.as_deref_mut() {
        // An observer: a full disk must not fail the tool call.
        let _ = writeln!(out, "{}", json!({"call": call, "tool": tool, "state": state})).and_then(|()| out.flush());
    }
}

/// Writes the snapshot where `--study-tools` will accept it and returns the lead CLI tool argument naming it.
pub fn stage_context(directory: &Path, snapshot: &Value) -> Result<String, String> {
    let path = directory.join(CONTEXT_FILE);
    std::fs::write(&path, serde_json::to_vec(snapshot).map_err(|_| "Tutorio could not prepare the chat tools.")?)
        .map_err(|_| "Tutorio could not prepare the chat tools.")?;
    Ok(format!("{TOOL_PREFIX}{}", path.display()))
}

pub fn serve(
    mut reader: impl BufRead,
    mut writer: impl Write,
    mut sink: Option<&mut dyn Write>,
    mut steps: Option<&mut dyn Write>,
    context: &Value,
    mut events: Option<&mut CallLog<'_>>,
) -> io::Result<()> {
    let mut calls = 0;
    while let Some(line) = read_frame(&mut reader)? {
        let Ok(request) = serde_json::from_slice::<Value>(&line) else { continue };
        let Some(id) = request.get("id") else { continue };
        let params = &request["params"];
        let result = match request["method"].as_str().unwrap_or("") {
            "initialize" => Some(json!({"protocolVersion":protocol(&params["protocolVersion"]),
                "capabilities":{"tools":{"listChanged":false}},
                "serverInfo":{"name":"tutorio-study","version":env!("CARGO_PKG_VERSION")}})),
            "ping" => Some(json!({})),
            "tools/list" => Some(json!({ "tools": TOOLS.iter().map(|(name, description)| json!({
                "name": name, "description": description, "inputSchema": schema(name),
            })).collect::<Vec<_>>() })),
            "tools/call" => {
                let name = params["name"].as_str().unwrap_or("unknown");
                calls += 1;
                write_step(&mut steps, calls, name, "running");
                let open = events.as_deref_mut().map(|log| log.begin(name, &params["arguments"]));
                let mut result = call(name, &params["arguments"], context);
                cap_text_blocks(&mut result);
                if let Some(receipt) = result.get("structuredContent")
                    && let Some(log) = sink.as_deref_mut()
                    && write_frame(log, receipt).is_err()
                {
                    result = rejected("Tutorio could not keep this proposal.");
                }
                if let (Some(log), Some(open)) = (events.as_deref_mut(), open) {
                    log.end(open, result["isError"] != true);
                }
                write_step(&mut steps, calls, name, if result["isError"] == true { "failed" } else { "done" });
                Some(result)
            }
            _ => None,
        };
        let response = match result {
            Some(result) => json!({"jsonrpc":"2.0","id":id,"result":result}),
            None => json!({"jsonrpc":"2.0","id":id,"error":{"code":-32601,"message":"Unknown tool method."}}),
        };
        write_frame(&mut writer, &response)?;
    }
    Ok(())
}

fn schema(tool: &str) -> Value {
    if tool == "propose_session" {
        return json!({
            "type": "object",
            "properties": {
                "kind": {"type": "string", "enum": ["today", "practice", "mock"]},
                "topic": {"type": "string"},
            },
            "required": ["kind"],
            "additionalProperties": false,
        });
    }
    if tool == "propose_diagnostic" {
        return json!({
            "type": "object",
            "properties": {"concepts": {"type": "array", "items": {"type": "string"}, "minItems": 1}},
            "additionalProperties": false,
        });
    }
    if tool != "propose_setup" {
        return json!({"type":"object","properties":{},"additionalProperties":false});
    }
    json!({
        "type": "object",
        "properties": {
            "exam_date": {"type": "string", "description": "YYYY-MM-DD"},
            "target_percent": {"type": "integer", "minimum": 1, "maximum": 100},
            "preparedness": {"type": "integer", "minimum": 1, "maximum": 5},
            "hours_per_week": {"type": "integer", "minimum": 1, "maximum": 80},
        },
        "required": ["target_percent", "preparedness", "hours_per_week"],
        "additionalProperties": false,
    })
}

fn call(name: &str, arguments: &Value, context: &Value) -> Value {
    let section = match name {
        "read_course" => "course",
        "read_goal" => "goal",
        "read_readiness" => "readiness",
        "propose_setup" => return propose_setup(arguments, context),
        "propose_diagnostic" => return propose_diagnostic(arguments, context),
        "show_plan" => return show_plan(context),
        "propose_session" => return propose_session(arguments, context),
        _ => return rejected("Unknown tool."),
    };
    if context.is_null() {
        return rejected("No course is open in this conversation.");
    }
    json!({"content":[{"type":"text","text":context[section].to_string()}]})
}

/// Validates a proposal and returns it as a receipt; the learner applies it, never this tool.
fn propose_setup(arguments: &Value, context: &Value) -> Value {
    if context.is_null() {
        return rejected("No course is open in this conversation, so there is no goal to set up.");
    }
    let Some(object) = arguments.as_object() else {
        return rejected("propose_setup arguments must be an object.");
    };
    if let Some(unknown) = object.keys().find(|key| !SETUP_KEYS.contains(&key.as_str())) {
        return rejected(&format!("propose_setup does not take {unknown}."));
    }
    let number = |field: &str| -> Result<u8, String> {
        let value = &arguments[field];
        let whole = value.as_u64().ok_or_else(|| format!("propose_setup needs {field} as a whole number."))?;
        // Too large for a u8 is out of range all the same; 0 makes validation name the field's range.
        Ok(u8::try_from(whole).unwrap_or(0))
    };
    let exam_date = match &arguments["exam_date"] {
        Value::Null => None,
        Value::String(date) => Some(date.trim().to_owned()),
        _ => return rejected("propose_setup needs exam_date as a YYYY-MM-DD date, or no exam_date."),
    };
    let fields = (number("target_percent"), number("preparedness"), number("hours_per_week"));
    let (target_percent, preparedness, hours_per_week) = match fields {
        (Ok(target), Ok(preparedness), Ok(hours)) => (target, preparedness, hours),
        (Err(error), _, _) | (_, Err(error), _) | (_, _, Err(error)) => return rejected(&error),
    };
    if let Err(error) = crate::study::validate_goal(exam_date.as_deref(), target_percent, preparedness, hours_per_week) {
        return rejected(&error);
    }
    json!({
        "content": [{"type":"text","text":"Proposal saved. It is waiting for the learner to confirm it in Tutorio; nothing has changed yet. Tell the learner what you proposed and that they can confirm or dismiss it."}],
        "structuredContent": {
            "kind": SETUP_KIND,
            "courseId": context["courseId"],
            "payload": {
                "examDate": exam_date,
                "targetPercent": target_percent,
                "preparedness": preparedness,
                "hoursPerWeek": hours_per_week,
            },
        },
    })
}

/// Returns the snapshot's plan and a receipt the desktop turns into a shown `plan` card. Nothing to confirm.
fn show_plan(context: &Value) -> Value {
    if context.is_null() || context["plan"].is_null() {
        return rejected("No course is open in this conversation, so there is no plan to show.");
    }
    json!({
        "content": [{"type":"text","text":format!("The plan is open for the learner in Tutorio. Its numbers: {}", context["plan"])}],
        "structuredContent": {"kind": PLAN_KIND, "courseId": context["courseId"], "payload": {}},
    })
}

/// Checks a diagnostic proposal against the snapshot's diagnostics and returns it as a receipt; the desktop checks it
/// again against the study record when the run ends, and the learner starts it, never this tool.
fn propose_diagnostic(arguments: &Value, context: &Value) -> Value {
    if context.is_null() {
        return rejected("No course is open in this conversation, so there is no diagnostic to propose.");
    }
    let Some(object) = arguments.as_object() else {
        return rejected("propose_diagnostic arguments must be an object.");
    };
    if let Some(unknown) = object.keys().find(|key| key.as_str() != "concepts") {
        return rejected(&format!("propose_diagnostic does not take {unknown}."));
    }
    let concepts = match &arguments["concepts"] {
        Value::Null => None,
        Value::Array(items) if !items.is_empty() => {
            match items.iter().map(|item| item.as_str().map(|title| title.trim().to_owned())).collect::<Option<Vec<_>>>() {
                Some(titles) => Some(titles),
                None => return rejected("propose_diagnostic needs concepts as a list of concept titles."),
            }
        }
        _ => return rejected("propose_diagnostic needs concepts as a list of concept titles, or no concepts."),
    };
    let available = context["diagnostics"].as_array().cloned().unwrap_or_default();
    // The study record's title match: whitespace-collapsed, case-insensitive.
    let same = |a: &str, b: &str| a.to_lowercase().split_whitespace().eq(b.to_lowercase().split_whitespace());
    let chosen: Vec<&Value> = match &concepts {
        Some(titles) => {
            if let Some(unknown) =
                titles.iter().find(|title| !available.iter().any(|d| d["concept"].as_str().is_some_and(|c| same(c, title))))
            {
                return rejected(&format!("This course has no diagnostic for \"{unknown}\"."));
            }
            available.iter().filter(|d| titles.iter().any(|t| d["concept"].as_str().is_some_and(|c| same(c, t)))).collect()
        }
        None => available.iter().filter(|d| d["taken"] != true).collect(),
    };
    if chosen.is_empty() {
        return rejected("There is no diagnostic left to take in this course.");
    }
    let questions: u64 = chosen.iter().filter_map(|d| d["questions"].as_u64()).sum();
    json!({
        "content": [{"type":"text","text":format!("Proposal saved: a diagnostic of {questions} questions. It is waiting for the learner to confirm it in Tutorio; nothing has started yet. Tell the learner what it covers and that they can start or dismiss it.")}],
        "structuredContent": {
            "kind": DIAGNOSTIC_KIND,
            "courseId": context["courseId"],
            "payload": {"concepts": concepts},
        },
    })
}

/// Checks a session proposal against the snapshot and returns it as a receipt; the desktop resolves it against the
/// study record when the run ends, and the learner starts it, never this tool.
fn propose_session(arguments: &Value, context: &Value) -> Value {
    if context.is_null() {
        return rejected("No course is open in this conversation, so there is no session to propose.");
    }
    let Some(object) = arguments.as_object() else {
        return rejected("propose_session arguments must be an object.");
    };
    if let Some(unknown) = object.keys().find(|key| !["kind", "topic"].contains(&key.as_str())) {
        return rejected(&format!("propose_session does not take {unknown}."));
    }
    let topic = match &arguments["topic"] {
        Value::Null => None,
        Value::String(topic) if !topic.trim().is_empty() => Some(topic.trim().to_owned()),
        _ => return rejected("propose_session needs topic as a concept title, or no topic."),
    };
    let same = |a: &str, b: &str| a.to_lowercase().split_whitespace().eq(b.to_lowercase().split_whitespace());
    if let Some(topic) = &topic
        && !context["course"]["concepts"].as_array().is_some_and(|all| all.iter().any(|c| c.as_str().is_some_and(|c| same(c, topic))))
    {
        return rejected(&format!("This course has no topic called \"{topic}\"."));
    }
    let kind = arguments["kind"].as_str().unwrap_or_default();
    let text = match (kind, &topic) {
        ("today", _) if context["plan"]["plan"].as_array().is_none_or(Vec::is_empty) => {
            return rejected("There is no week plan yet: the learner has not set their weekly study hours.");
        }
        ("today", _) => "today's session from their week plan".to_owned(),
        ("practice", Some(topic)) => format!("practice on {topic}"),
        ("practice", None) => return rejected("propose_session needs a topic for practice."),
        ("mock", Some(topic)) => format!("the timed mock on {topic}"),
        ("mock", None) => "the timed course mock".to_owned(),
        _ => return rejected("propose_session needs kind \"today\", \"practice\" or \"mock\"."),
    };
    json!({
        "content": [{"type":"text","text":format!("Proposal saved: {text}. It is waiting for the learner to start it in Tutorio; nothing has started yet. Tell the learner what it is and that they can start or dismiss it.")}],
        "structuredContent": {
            "kind": SESSION_KIND,
            "courseId": context["courseId"],
            "payload": {"sessionKind": kind, "topic": topic},
        },
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn context() -> Value {
        json!({"courseId":"c1","course":{"topic":"Statistics"},"goal":{"targetPercent":70},"readiness":{"percent":0}})
    }

    fn exchange(calls: &[Value], context: &Value) -> (Vec<Value>, Vec<u8>) {
        let mut requests = Vec::new();
        for (index, call) in calls.iter().enumerate() {
            write_frame(&mut requests, &json!({"id": index, "method": "tools/call", "params": call})).unwrap();
        }
        let (mut replies, mut receipts) = (Vec::new(), Vec::new());
        serve(requests.as_slice(), &mut replies, Some(&mut receipts), None, context, None).unwrap();
        let replies = String::from_utf8(replies).unwrap().lines().map(|line| serde_json::from_str(line).unwrap()).collect();
        (replies, receipts)
    }

    #[test]
    fn reads_the_snapshot_sections_and_writes_no_receipt() {
        let calls = ["read_course", "read_goal", "read_readiness"].map(|name| json!({"name": name, "arguments": {}}));
        let (replies, receipts) = exchange(&calls, &context());
        assert!(replies[0]["result"]["content"][0]["text"].as_str().unwrap().contains("Statistics"));
        assert!(replies[1]["result"]["content"][0]["text"].as_str().unwrap().contains("70"));
        assert!(replies.iter().all(|reply| reply["result"]["isError"].is_null()));
        assert!(receipts.is_empty());
    }

    #[test]
    fn propose_setup_rejects_out_of_range_input_with_a_readable_error() {
        let bad = [
            (json!({"target_percent": 0, "preparedness": 3, "hours_per_week": 10}), "target score must be between 1 and 100"),
            (json!({"target_percent": 300, "preparedness": 3, "hours_per_week": 10}), "target score must be between 1 and 100"),
            (json!({"target_percent": 70, "preparedness": 6, "hours_per_week": 10}), "Preparedness must be between 1 and 5"),
            (json!({"target_percent": 70, "preparedness": 3, "hours_per_week": 81}), "hours must be between 1 and 80"),
            (json!({"target_percent": 70, "preparedness": 3, "hours_per_week": 10, "exam_date": "next week"}), "valid exam date"),
            (json!({"target_percent": 70.5, "preparedness": 3, "hours_per_week": 10}), "target_percent as a whole number"),
            (json!({"preparedness": 3, "hours_per_week": 10}), "target_percent as a whole number"),
            (json!({"target_percent": 70, "preparedness": 3, "hours_per_week": 10, "familiarity": "advanced"}), "does not take familiarity"),
        ];
        let calls: Vec<Value> = bad.iter().map(|(arguments, _)| json!({"name": "propose_setup", "arguments": arguments})).collect();
        let (replies, receipts) = exchange(&calls, &context());
        for (reply, (_, message)) in replies.iter().zip(bad) {
            assert_eq!(reply["result"]["isError"], true);
            let text = reply["result"]["content"][0]["text"].as_str().unwrap();
            assert!(text.contains(message), "{text}");
        }
        assert!(receipts.is_empty());
    }

    #[test]
    fn propose_setup_writes_a_receipt_and_says_it_waits_for_the_learner() {
        let call = json!({"name": "propose_setup", "arguments": {"exam_date": "2027-01-14", "target_percent": 70, "preparedness": 2, "hours_per_week": 8}});
        let (replies, receipts) = exchange(&[call], &context());
        assert!(replies[0]["result"]["content"][0]["text"].as_str().unwrap().contains("waiting for the learner"));
        let receipt: Value = serde_json::from_slice(&receipts).unwrap();
        assert_eq!(receipt["kind"], "setup");
        assert_eq!(receipt["courseId"], "c1");
        assert_eq!(receipt["payload"], json!({"examDate":"2027-01-14","targetPercent":70,"preparedness":2,"hoursPerWeek":8}));
    }

    #[test]
    fn show_plan_returns_the_snapshots_plan_and_a_plan_receipt() {
        let mut context = context();
        context["plan"] = json!({"verdict": "You're at 48%, 22 points short of your target"});
        let (replies, receipts) = exchange(&[json!({"name": "show_plan", "arguments": {}})], &context);
        assert!(replies[0]["result"]["content"][0]["text"].as_str().unwrap().contains("22 points short"));
        let receipt: Value = serde_json::from_slice(&receipts).unwrap();
        assert_eq!(receipt, json!({"kind": "plan", "courseId": "c1", "payload": {}}));
        assert_eq!(step_text("show_plan", None).0, "Drafted your week");
    }

    #[test]
    fn without_a_course_every_tool_refuses() {
        let call = json!({"name": "propose_setup", "arguments": {"target_percent": 70, "preparedness": 2, "hours_per_week": 8}});
        let (replies, receipts) = exchange(&[call, json!({"name": "read_goal", "arguments": {}})], &Value::Null);
        assert!(replies.iter().all(|reply| reply["result"]["isError"] == true));
        assert!(receipts.is_empty());
    }

    #[test]
    fn each_call_writes_a_running_then_a_finished_step_line() {
        let mut requests = Vec::new();
        for (id, name) in ["read_course", "read_goal"].iter().enumerate() {
            write_frame(&mut requests, &json!({"id": id, "method": "tools/call", "params": {"name": name, "arguments": {}}})).unwrap();
        }
        let (mut replies, mut steps) = (Vec::new(), Vec::new());
        serve(requests.as_slice(), &mut replies, None, Some(&mut steps), &context(), None).unwrap();
        let lines: Vec<Value> = String::from_utf8(steps).unwrap().lines().map(|l| serde_json::from_str(l).unwrap()).collect();
        assert_eq!(lines, [
            json!({"call":1,"tool":"read_course","state":"running"}),
            json!({"call":1,"tool":"read_course","state":"done"}),
            json!({"call":2,"tool":"read_goal","state":"running"}),
            json!({"call":2,"tool":"read_goal","state":"done"}),
        ]);
    }

    #[test]
    fn step_text_is_plain_language_and_never_the_tool_name() {
        assert_eq!(step_text("read_course", Some("STA111 Descriptive Statistics")), ("Read your course".into(), "STA111".into()));
        assert_eq!(step_text("read_course", Some("World History")).1, "World History");
        assert_eq!(step_text("read_goal", None).0, "Checked your goal");
        assert_eq!(step_text("read_readiness", None).0, "Checked your readiness");
        assert_eq!(step_text("propose_setup", None).0, "Proposed a setup");
        // A step is a finished tool call: its detail stays true after the learner acts, so it never claims a wait.
        for tool in ["propose_setup", "propose_diagnostic", "propose_session"] {
            assert!(step_text(tool, None).1.starts_with("Sent to you"), "{tool}");
        }
        let (title, detail) = step_text("delete_everything", Some("STA111"));
        assert_eq!(title, "Used a Tutorio tool");
        assert!(!title.contains("delete") && !detail.contains("delete"));
        for tool in ["read_course", "read_goal", "read_readiness", "propose_setup", "x_y"] {
            let (title, detail) = step_text(tool, Some("STA111"));
            assert!(!title.contains('_') && !detail.contains('_'), "{title} {detail}");
        }
    }
}

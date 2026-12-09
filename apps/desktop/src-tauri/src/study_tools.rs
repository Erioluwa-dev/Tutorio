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
/// The tool argument that tells a lead CLI run to serve these tools, followed by the context file's path.
pub const TOOL_PREFIX: &str = "study:";
/// The card kind a `propose_setup` receipt becomes.
pub const SETUP_KIND: &str = "setup";

const TOOLS: [(&str, &str); 4] = [
    ("read_course", "Read the learner's course: topic, exam date, target score and roadmap concepts."),
    ("read_goal", "Read the learner's goal: exam date, target score and grade, preparedness and weekly study hours."),
    ("read_readiness", "Read the learner's readiness: coverage of the roadmap and how many concepts they have covered."),
    (
        "propose_setup",
        "Propose a goal setup for the learner to confirm in Tutorio. Nothing changes until they confirm it. \
         exam_date is optional (YYYY-MM-DD); target_percent 1-100; preparedness 1 (not ready) to 5 (fully ready); \
         hours_per_week 1-80.",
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
    let context = temp_path(std::env::args_os().nth(2), CONTEXT_FILE)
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
        &context,
        call_log.as_mut(),
    )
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
    context: &Value,
    mut events: Option<&mut CallLog<'_>>,
) -> io::Result<()> {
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
        serve(requests.as_slice(), &mut replies, Some(&mut receipts), context, None).unwrap();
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
    fn without_a_course_every_tool_refuses() {
        let call = json!({"name": "propose_setup", "arguments": {"target_percent": 70, "preparedness": 2, "hours_per_week": 8}});
        let (replies, receipts) = exchange(&[call, json!({"name": "read_goal", "arguments": {}})], &Value::Null);
        assert!(replies.iter().all(|reply| reply["result"]["isError"] == true));
        assert!(receipts.is_empty());
    }
}

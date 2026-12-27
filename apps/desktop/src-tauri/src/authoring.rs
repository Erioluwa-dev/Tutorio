use std::io::{self, BufRead, Write};
use std::path::Path;

use serde_json::{Map, Value, json};

use crate::acp_server::{read_frame, write_frame};
use crate::attachments::ResolvedImage;
use crate::run_events::CallLog;
use crate::study::flashcards::{FLASHCARD_MAX, FLASHCARD_TEXT_MAX};
use crate::study::{
    ASSESSMENT_SIZE, CONCEPT_MOCK_SIZE, GO_DEEPER_HEADING, MOCK_MIN_MINUTES, NOTE_BODY_MAX, NOTE_DIAGRAM_LIMIT,
    NOTE_EXAMPLE_MAX, NOTE_FORMULA_LIMIT, NOTE_SUMMARY_MAX, NOTE_WORD_LIMIT, QUESTION_FEEDBACK_MAX,
    QUESTION_PROMPT_MAX, ROADMAP_MAX_ITEMS, ROADMAP_MIN_ITEMS, note_words,
};

const TOOLS: [(&str, &str, &[&str], &[&str]); 8] = [
    (
        "set_roadmap",
        "Draft a structured subtopic roadmap ordered from foundational prerequisites to advanced nuances, derivations, and synthesis.",
        &["items"],
        &[],
    ),
    (
        "create_note",
        "Draft a focused concept note of at most 2,500 words in total: formal definitions and explanations, real-life applications, key formulas, diagrams, and progressive worked examples. \
         Place diagram N on its own line as [[diagram N]] in the body or example.",
        &["title", "summary", "body", "example"],
        &["formulas", "diagrams"],
    ),
    (
        "create_quiz",
        "Draft quiz questions, choices, keys and feedback.",
        &["title", "instructions", "questions"],
        &[],
    ),
    (
        "set_assignment",
        "Draft a rubric-based assignment and its submission format.",
        &["title", "instructions", "format", "rubric"],
        &[],
    ),
    (
        "set_test",
        "Draft a test with a declared time limit and answer release policy.",
        &["title", "instructions", "questions", "minutes"],
        &[],
    ),
    (
        "set_exam",
        "Draft a timed mock exam with questions and a time limit.",
        &["title", "instructions", "questions", "minutes"],
        &[],
    ),
    (
        "create_flashcards",
        "Draft recall flashcards for one saved study guide: a question on the front, a short answer on the back, \
         and a quote copied word for word from the guide that supports the answer. Cards whose quote is not in the guide are dropped.",
        &["title", "cards"],
        &[],
    ),
    (
        "replace_questions",
        "Replace questions the independent checker disagreed with, keeping each question's number.",
        &["questions"],
        &[],
    ),
];

const QUESTION_KEYS: [&str; 7] = ["prompt", "choices", "correct_index", "feedback", "diagram", "number", "evidence"];

pub fn run() -> io::Result<()> {
    let tool = std::env::args().nth(2);
    let raw_sink = std::env::args_os()
        .nth(3)
        .filter(|arg| !arg.is_empty())
        .or_else(|| std::env::var_os("TUTORIO_AUTHORING_RECEIPTS"));
    let mut sink = raw_sink.and_then(|path| {
        let path = std::fs::canonicalize(path).ok()?;
        let temp = std::fs::canonicalize(std::env::temp_dir()).ok()?;
        if !path.starts_with(temp) || path.file_name()? != "tutorio-authoring-receipts.jsonl" {
            return None;
        }
        std::fs::OpenOptions::new().append(true).open(path).ok()
    });
    let images = load_vision_manifest(
        std::env::args_os()
            .nth(4)
            .or_else(|| std::env::var_os("TUTORIO_VISION_IMAGES")),
    );
    // The run-event file is held to the same rule as the receipts file: inside the temp dir, fixed name.
    let mut events_file = std::env::var_os("TUTORIO_RUN_EVENTS").and_then(|path| {
        let path = std::fs::canonicalize(path).ok()?;
        let temp = std::fs::canonicalize(std::env::temp_dir()).ok()?;
        if !path.starts_with(temp) || path.file_name()? != "tutorio-run-events.jsonl" {
            return None;
        }
        std::fs::OpenOptions::new().append(true).open(path).ok()
    });
    let mut call_log = events_file
        .as_mut()
        .map(|file| CallLog::new(file, std::env::var("TUTORIO_RUN_PARENT").ok()));
    serve_with_events(
        io::stdin().lock(),
        io::stdout().lock(),
        sink.as_mut().map(|file| file as &mut dyn Write),
        &images,
        tool.as_deref(),
        call_log.as_mut(),
    )
}

pub fn run_vision_only() -> io::Result<()> {
    let images = load_vision_manifest(
        std::env::args_os()
            .nth(2)
            .or_else(|| std::env::var_os("TUTORIO_VISION_IMAGES")),
    );
    serve(io::stdin().lock(), io::stdout().lock(), None, &images, None)
}

fn load_vision_manifest(raw: Option<std::ffi::OsString>) -> Vec<ResolvedImage> {
    let Some(raw) = raw.filter(|arg| !arg.is_empty()) else {
        return Vec::new();
    };
    let Ok(path) = std::fs::canonicalize(raw) else {
        return Vec::new();
    };
    let Ok(temp) = std::fs::canonicalize(std::env::temp_dir()) else {
        return Vec::new();
    };
    if !path.starts_with(temp)
        || path.file_name().and_then(|n| n.to_str()) != Some("tutorio-vision-images.json")
    {
        return Vec::new();
    }
    std::fs::read(&path)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Vec<ResolvedImage>>(&bytes).ok())
        .unwrap_or_default()
}

pub fn receipts(path: &Path) -> Result<Vec<Value>, String> {
    let file = std::fs::File::open(path)
        .map_err(|_| "The tutor did not return the requested artifacts.")?;
    let mut reader = io::BufReader::new(file);
    let mut frames = Vec::new();
    while let Some(frame) =
        read_frame(&mut reader).map_err(|_| "The artifacts exceeded the allowed size.")?
    {
        if frames.len() >= 64 {
            return Err("The tutor returned too many artifacts.".into());
        }
        frames.push(
            serde_json::from_slice(&frame)
                .map_err(|_| "The tutor returned an invalid artifact.")?,
        );
    }
    Ok(frames)
}

fn serve(
    reader: impl BufRead,
    writer: impl Write,
    sink: Option<&mut dyn Write>,
    images: &[ResolvedImage],
    tool: Option<&str>,
) -> io::Result<()> {
    serve_with_events(reader, writer, sink, images, tool, None)
}

/// `serve`, plus a run-event line (D-39) for every `tools/call`: `pending` on arrival, then `succeeded` or `failed`.
fn serve_with_events(
    mut reader: impl BufRead,
    mut writer: impl Write,
    mut sink: Option<&mut dyn Write>,
    images: &[ResolvedImage],
    tool: Option<&str>,
    mut events: Option<&mut CallLog<'_>>,
) -> io::Result<()> {
    while let Some(line) = read_frame(&mut reader)? {
        let Ok(request) = serde_json::from_slice::<Value>(&line) else {
            continue;
        };
        let Some(id) = request.get("id") else {
            continue;
        };
        let method = request["method"].as_str().unwrap_or("");
        let params = &request["params"];
        let result = match method {
            "initialize" => Some(
                json!({"protocolVersion":protocol(&params["protocolVersion"]),
                "capabilities":{"tools":{"listChanged":false}},
                "serverInfo":{"name":"tutorio-authoring","version":env!("CARGO_PKG_VERSION")}}),
            ),
            "ping" => Some(json!({})),
            "tools/list" => {
                let mut tools: Vec<Value> = TOOLS.iter()
                    .filter(|(name, _, _, _)| Some(*name) == tool)
                    .map(|(name, description, fields, optional)| json!({
                        "name": name,
                        "description": description,
                        "inputSchema": schema(name, fields, optional),
                    }))
                    .collect();
                if !images.is_empty() {
                    tools.push(json!({
                        "name": "view_attached_images",
                        "description": "Inspect the images attached by the learner (lecture slides, syllabus pages, past questions, or handwritten assignment work).",
                        "inputSchema": {
                            "type": "object",
                            "properties": {},
                            "additionalProperties": false
                        }
                    }));
                }
                Some(json!({ "tools": tools }))
            }
            "tools/call" => {
                let open = events.as_deref_mut().map(|log| {
                    let name = params["name"].as_str().unwrap_or("unknown");
                    log.begin(name, &params["arguments"])
                });
                let mut result = if params["name"] == "view_attached_images" && !images.is_empty() {
                    view_images_response(images)
                } else if tool.is_some_and(|name| params["name"] == name) {
                    invoke(params)
                } else {
                    rejected("Unknown tool.")
                };
                cap_text_blocks(&mut result);
                if let Some(artifact) = result.get("structuredContent")
                    && let Some(log) = sink.as_deref_mut()
                    && write_frame(log, artifact).is_err()
                {
                    result = rejected("Tutorio could not retain this artifact.");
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
            None => {
                json!({"jsonrpc":"2.0","id":id,"error":{"code":-32601,"message":"Unknown tool method."}})
            }
        };
        write_frame(&mut writer, &response)?;
    }
    Ok(())
}

pub(crate) fn protocol(requested: &Value) -> &str {
    requested
        .as_str()
        .filter(|version| {
            ["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"].contains(version)
        })
        .unwrap_or("2025-11-25")
}

/// Minimum and maximum number of questions accepted by an assessment tool.
fn question_count(tool: &str) -> Option<(usize, usize)> {
    match tool {
        "create_quiz" => Some((5, ASSESSMENT_SIZE)),
        "set_exam" => Some((10, CONCEPT_MOCK_SIZE)),
        _ => None,
    }
}

fn schema(tool: &str, fields: &[&str], optional: &[&str]) -> Value {
    let properties: Map<String, Value> = fields.iter().chain(optional.iter()).map(|name| {
        let description = match *name {
            "items" => json!({
                "type": "array",
                "minItems": ROADMAP_MIN_ITEMS,
                "maxItems": ROADMAP_MAX_ITEMS,
                "description": "One to three ordered topics grouping the syllabus into coherent study guides.",
                "items": {
                    "type": "object",
                    "required": ["title", "summary", "subtopics"],
                    "properties": {
                        "title": { "type": "string", "minLength": 1, "maxLength": 140 },
                        "summary": { "type": "string", "minLength": 1, "maxLength": 1500 },
                        "subtopics": {
                            "type": "array",
                            "minItems": 1,
                            "maxItems": 10,
                            "items": { "type": "string", "minLength": 1, "maxLength": 350 }
                        }
                    },
                    "additionalProperties": false
                }
            }),
            "questions" => {
                let (min, max) = question_count(tool).unwrap_or((1, 80));
                let mut required = vec!["prompt", "choices", "correct_index", "feedback"];
                if matches!(tool, "create_quiz" | "set_exam" | "replace_questions") {
                    required.push("evidence");
                }
                if tool == "replace_questions" {
                    required.push("number");
                }
                json!({
                    "type":"array","minItems":min,"maxItems":max,"items":{"type":"object",
                        "required":required,
                        "properties":{"number":{"type":"integer","minimum":1},
                            "prompt":{"type":"string","maxLength":QUESTION_PROMPT_MAX},
                            "choices":{"type":"array","items":{"type":"string","maxLength":1000},"minItems":2,"maxItems":5},
                            "correct_index":{"type":"integer","minimum":0},
                            "feedback":{"type":"string","maxLength":QUESTION_FEEDBACK_MAX,"description":"Thorough step-by-step explanation of why the correct choice holds and why distractors fail."},
                            "evidence":{"type":"array","minItems":1,"maxItems":3,"items":{"type":"string","pattern":"^E([1-9]|1[0-2])$"}},
                            "diagram":crate::diagram::schema()},
                        "additionalProperties":false}
                })
            }
            "diagrams" => json!({
                "type":"array","minItems":0,"maxItems":NOTE_DIAGRAM_LIMIT,
                "description":"Hand-drawn diagrams for the note, numbered from 1. Put [[diagram N]] on its own line where each belongs.",
                "items":crate::diagram::schema()
            }),
            "formulas" => json!({
                "type":"array","minItems":0,"maxItems":NOTE_FORMULA_LIMIT,
                "description":"Only the formulas a student would actually use or revise (at most 6), in LaTeX without surrounding $ signs, each with a one- or two-sentence meaning naming its symbols, units and when it applies.",
                "items":{"type":"object",
                    "required":["latex","meaning"],
                    "properties":{
                        "latex":{"type":"string","minLength":1,"maxLength":800},
                        "meaning":{"type":"string","minLength":1,"maxLength":600}
                    },
                    "additionalProperties":false}
            }),
            "summary" => json!({
                "type":"string","minLength":1,"maxLength":NOTE_SUMMARY_MAX,
                "description":"2 to 4 sentences: the core idea and why it matters. It doubles as the revision summary, so the body never repeats it."
            }),
            "body" => json!({
                "type":"string","minLength":1,"maxLength":NOTE_BODY_MAX,
                "description":"Focused Markdown note with ## and ### headings: the core ideas, a short misconceptions table, and optionally a final `## Go deeper` section for extension material. Inline ($...$) or block ($$...$$) LaTeX math. Summary, body and example together stay within 2,500 words."
            }),
            "example" => json!({
                "type":"string","minLength":1,"maxLength":NOTE_EXAMPLE_MAX,
                "description":"Two worked examples (three only when the topic truly needs it): one foundational, one edge case or exam trap, each using a scenario not already worked in the body. Step headings, plain-English move notes before $$...$$ display math lines, and **bold** final answers."
            }),
            "cards" => json!({
                "type":"array","minItems":1,"maxItems":FLASHCARD_MAX,
                "items":{"type":"object",
                    "required":["front","back","quote"],
                    "properties":{
                        "front":{"type":"string","minLength":1,"maxLength":FLASHCARD_TEXT_MAX,"description":"A question or prompt that asks the student to recall one idea."},
                        "back":{"type":"string","minLength":1,"maxLength":FLASHCARD_TEXT_MAX,"description":"The short answer."},
                        "quote":{"type":"string","minLength":1,"maxLength":FLASHCARD_TEXT_MAX,"description":"A sentence or phrase copied exactly from the saved guide that supports the answer."}
                    },
                    "additionalProperties":false}
            }),
            "format" => json!({"type":"string","enum":["written"]}),
            "rubric" => json!({"type":"array","minItems":1,"maxItems":6,"items":{"type":"string","minLength":1,"maxLength":600}}),
            "minutes" => json!({"type":"integer","minimum":if tool == "set_exam" { MOCK_MIN_MINUTES } else { 1 },"maximum":180}),
            _ => json!({"type":"string","minLength":1,"maxLength":4000}),
        };
        ((*name).into(), description)
    }).collect();
    json!({"type":"object","properties":properties,"required":fields,"additionalProperties":false})
}

fn invoke(params: &Value) -> Value {
    let Some((name, _, fields, optional)) = TOOLS.iter().find(|(name, _, _, _)| params["name"] == *name) else {
        return rejected("Unknown authoring tool.");
    };
    let arguments = &params["arguments"];
    let Some(object) = arguments.as_object() else {
        return rejected("Authoring arguments must be an object.");
    };
    if *name == "set_assignment" && arguments["format"] != "written" {
        return rejected(r#"Retry set_assignment with "format": "written" and open-ended written instructions."#);
    }
    if let Some((min, max)) = question_count(name)
        && !arguments["questions"].as_array().is_some_and(|questions| (min..=max).contains(&questions.len()))
    {
        return rejected(&format!("{name} needs between {min} and {max} questions."));
    }
    if *name == "set_exam"
        && arguments["minutes"].as_u64().is_some_and(|minutes| minutes < u64::from(MOCK_MIN_MINUTES))
    {
        return rejected(&format!("set_exam needs at least {MOCK_MIN_MINUTES} minutes for its questions."));
    }
    if let Some(problem) = diagram_problem(arguments) {
        return rejected(&problem);
    }
    if *name == "create_note"
        && let Some(problem) = note_length_problem(arguments)
    {
        return rejected(&problem);
    }
    let required_ok = fields
        .iter()
        .all(|field| object.contains_key(*field) && valid(field, &arguments[*field]));
    let all_known_and_valid = object.iter().all(|(key, val)| {
        if fields.contains(&key.as_str()) {
            true
        } else if optional.contains(&key.as_str()) {
            val.is_null() || valid(key, val)
        } else {
            false
        }
    });
    if !required_ok || !all_known_and_valid {
        return rejected(
            "The artifact did not match the tool schema. Check all fields and question keys.",
        );
    }
    let artifact = json!({"kind":name,"draft":arguments});
    json!({"content":[{"type":"text","text":"Structured draft accepted. Return the draft to Tutorio for course validation before use."}],"structuredContent":artifact})
}

/// Rejects a note longer than the word limit, naming each part's count so the tutor knows what to cut.
fn note_length_problem(arguments: &Value) -> Option<String> {
    let words = |field: &str| arguments[field].as_str().map_or(0, note_words);
    let body = arguments["body"].as_str().unwrap_or_default();
    let (core, deeper) = crate::study::split_go_deeper(body);
    let (summary, example) = (words("summary"), words("example"));
    let (core, deeper) = (note_words(core), note_words(deeper));
    let total = summary + core + deeper + example;
    (total > NOTE_WORD_LIMIT).then(|| {
        format!(
            "The note has {total} words; the limit is {NOTE_WORD_LIMIT}. \
             Counts: summary {summary}, core body {core}, {GO_DEEPER_HEADING} {deeper}, worked examples {example}. \
             Cut repetition and side topics first, then call create_note again with the whole shorter note."
        )
    })
}

/// Explains the first diagram that cannot be drawn, so the tutor can fix it and call the tool again.
fn diagram_problem(arguments: &Value) -> Option<String> {
    if let Some(diagrams) = arguments.get("diagrams").and_then(Value::as_array) {
        if diagrams.len() > NOTE_DIAGRAM_LIMIT {
            return Some(format!("Use at most {NOTE_DIAGRAM_LIMIT} diagrams in a note."));
        }
        for (index, diagram) in diagrams.iter().enumerate() {
            if let Err(problem) = crate::diagram::validate(diagram) {
                return Some(format!("Diagram {}: {problem}", index + 1));
            }
        }
    }
    for (index, question) in arguments["questions"].as_array().into_iter().flatten().enumerate() {
        if let Some(diagram) = question.get("diagram").filter(|d| !d.is_null())
            && let Err(problem) = crate::diagram::validate(diagram)
        {
            return Some(format!("Question {} diagram: {problem}", index + 1));
        }
    }
    None
}

fn valid(field: &str, value: &Value) -> bool {
    match field {
        "items" => value.as_array().is_some_and(|items| {
            let mut titles = std::collections::HashSet::new();
            (ROADMAP_MIN_ITEMS..=ROADMAP_MAX_ITEMS).contains(&items.len())
                && items.iter().all(|item| {
                    item.as_object().is_some_and(|obj| obj.len() == 3)
                        && valid_text(&item["title"], 140)
                        && titles.insert(
                            item["title"]
                                .as_str()
                                .unwrap_or("")
                                .split_whitespace()
                                .collect::<Vec<_>>()
                                .join(" ")
                                .to_lowercase(),
                        )
                        && valid_text(&item["summary"], 1500)
                        && item["subtopics"].as_array().is_some_and(|subs| {
                            (1..=10).contains(&subs.len())
                                && subs.iter().all(|sub| valid_text(sub, 350))
                        })
                })
        }),
        "minutes" => value
            .as_u64()
            .is_some_and(|minutes| (1..=180).contains(&minutes)),
        "summary" => valid_text(value, NOTE_SUMMARY_MAX),
        "body" => valid_text(value, NOTE_BODY_MAX),
        "example" => valid_text(value, NOTE_EXAMPLE_MAX),
        "formulas" => value.as_array().is_some_and(|items| {
            items.len() <= NOTE_FORMULA_LIMIT
                && items.iter().all(|item| {
                    item.as_object().is_some_and(|obj| obj.len() == 2)
                        && valid_text(&item["latex"], 800)
                        && valid_text(&item["meaning"], 600)
                })
        }),
        "cards" => value.as_array().is_some_and(|items| {
            (1..=FLASHCARD_MAX).contains(&items.len())
                && items.iter().all(|item| {
                    item.as_object().is_some_and(|obj| obj.len() == 3)
                        && ["front", "back", "quote"].iter().all(|key| valid_text(&item[*key], FLASHCARD_TEXT_MAX))
                })
        }),
        "rubric" => value.as_array().is_some_and(|items| {
            (1..=6).contains(&items.len()) && items.iter().all(|item| valid_text(item, 600))
        }),
        "diagrams" => value.as_array().is_some_and(|items| items.iter().all(Value::is_object)),
        "questions" => value.as_array().is_some_and(|items| {
            items.iter().all(|item| {
                let Some(choices) = item["choices"].as_array() else {
                    return false;
                };
                item.as_object().is_some_and(|object| {
                    object.keys().all(|key| QUESTION_KEYS.contains(&key.as_str()))
                        && ["prompt", "choices", "correct_index", "feedback"]
                            .iter()
                            .all(|key| object.contains_key(*key))
                })
                    && item.get("number").is_none_or(|n| n.as_u64().is_some_and(|n| (1..=200).contains(&n)))
                    && (2..=5).contains(&choices.len())
                    && choices.iter().all(|choice| valid_text(choice, 1000))
                    && item["correct_index"]
                        .as_u64()
                        .is_some_and(|index| index < choices.len() as u64)
                    && valid_text(&item["prompt"], QUESTION_PROMPT_MAX)
                    && valid_text(&item["feedback"], QUESTION_FEEDBACK_MAX)
                    && item["evidence"].as_array().is_some_and(|labels| (1..=3).contains(&labels.len())
                        && labels.iter().all(|label| label.as_str().is_some_and(|s| {
                            s.strip_prefix('E').and_then(|n| n.parse::<u8>().ok()).is_some_and(|n| (1..=12).contains(&n))
                        })))
            })
        }),
        _ => valid_text(value, 4000),
    }
}

fn valid_text(value: &Value, max: usize) -> bool {
    value
        .as_str()
        .is_some_and(|text| !text.trim().is_empty() && text.len() <= max)
}

pub(crate) fn rejected(message: &str) -> Value {
    json!({"content":[{"type":"text","text":message}],"isError":true})
}

/// The real cap on one tool output: each text block is cut at `TOOL_TEXT_CAP`. Images and the retained artifact are untouched.
pub(crate) fn cap_text_blocks(result: &mut Value) {
    let Some(blocks) = result.get_mut("content").and_then(Value::as_array_mut) else { return };
    for block in blocks {
        if let Some(text) = block["text"].as_str().filter(|text| text.len() > crate::levels::TOOL_TEXT_CAP) {
            block["text"] = Value::String(crate::levels::cap_tool_text(text, crate::levels::TOOL_TEXT_CAP));
        }
    }
}

fn view_images_response(images: &[ResolvedImage]) -> Value {
    let mut content = Vec::with_capacity(images.len() * 2);
    for (index, img) in images.iter().enumerate() {
        content.push(json!({
            "type": "text",
            "text": format!("Attached image {} ({}):", index + 1, img.name),
        }));
        content.push(json!({
            "type": "image",
            "data": img.data_base64,
            "mimeType": img.mime_type,
        }));
    }
    json!({ "content": content })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_text_result_over_the_cap_is_cut_with_a_marker() {
        let mut result = json!({"content":[{"type":"text","text":"x".repeat(100_000)},{"type":"image","data":"y".repeat(100_000)}]});
        cap_text_blocks(&mut result);
        let text = result["content"][0]["text"].as_str().unwrap();
        assert!(text.len() < 66_000 && text.contains("100000 bytes"), "{}", text.len());
        assert_eq!(result["content"][1]["data"].as_str().unwrap().len(), 100_000);
    }

    #[test]
    fn every_tool_call_logs_pending_then_its_outcome_with_name_and_args() {
        let mut requests = Vec::new();
        let (mut replies, mut events) = (Vec::new(), Vec::new());
        let bad = json!({"title": "Rates"});
        write_frame(&mut requests, &json!({"id": 1, "method": "tools/call", "params": {"name": "create_note", "arguments": bad}})).unwrap();
        write_frame(&mut requests, &json!({"id": 2, "method": "tools/call", "params": {"name": "nope", "arguments": {}}})).unwrap();
        let mut log = CallLog::new(&mut events, Some("agent-1".into()));
        serve_with_events(requests.as_slice(), &mut replies, None, &[], Some("create_note"), Some(&mut log)).unwrap();
        let lines: Vec<Value> = String::from_utf8(events).unwrap().lines().map(|l| serde_json::from_str(l).unwrap()).collect();
        let summary: Vec<_> = lines.iter().map(|e| (e["toolName"].as_str().unwrap(), e["state"].as_str().unwrap())).collect();
        assert_eq!(summary, [("create_note", "pending"), ("create_note", "failed"), ("nope", "pending"), ("nope", "failed")]);
        assert_eq!(lines[0]["args"], bad);
        assert_eq!(lines[0]["runId"], lines[1]["runId"]);
        assert_ne!(lines[0]["runId"], lines[2]["runId"]);
        assert_eq!(lines[0]["parentId"], "agent-1");
        assert_eq!(lines[0]["startedAt"], lines[1]["startedAt"]);
        assert!(lines[0]["finishedAt"].is_null() && lines[1]["finishedAt"].is_string());
    }

    #[test]
    fn an_accepted_tool_call_logs_succeeded() {
        let mut requests = Vec::new();
        let (mut replies, mut events) = (Vec::new(), Vec::new());
        let draft = json!({"items": [{"title": "Limits", "summary": "Why limits matter.", "subtopics": ["Idea"]}]});
        write_frame(&mut requests, &json!({"id": 1, "method": "tools/call", "params": {"name": "set_roadmap", "arguments": draft}})).unwrap();
        let mut log = CallLog::new(&mut events, None);
        serve_with_events(requests.as_slice(), &mut replies, None, &[], Some("set_roadmap"), Some(&mut log)).unwrap();
        let states: Vec<String> = String::from_utf8(events).unwrap().lines()
            .map(|l| serde_json::from_str::<Value>(l).unwrap()["state"].as_str().unwrap().to_owned()).collect();
        assert_eq!(states, ["pending", "succeeded"], "if this fails on the draft's shape, the roadmap schema changed");
    }

    #[test]
    fn notes_session_cannot_author_an_assessment() {
        let mut requests = Vec::new();
        let mut replies = Vec::new();
        let mut receipts = Vec::new();
        write_frame(&mut requests, &json!({"id": 1, "method": "tools/list"})).unwrap();
        write_frame(&mut requests, &json!({"id": 2, "method": "tools/call", "params": {
            "name": "set_assignment", "arguments": {
                "title": "Rates", "instructions": "Explain your answer.", "format": "written",
                "rubric": ["Explain the method."]
            }
        }})).unwrap();
        serve(requests.as_slice(), &mut replies, Some(&mut receipts), &[], Some("create_note")).unwrap();
        let mut frames = replies.as_slice();
        let list: Value = serde_json::from_slice(&read_frame(&mut frames).unwrap().unwrap()).unwrap();
        let call: Value = serde_json::from_slice(&read_frame(&mut frames).unwrap().unwrap()).unwrap();
        let tools = list["result"]["tools"].as_array().unwrap();
        assert_eq!(tools.len(), 1);
        assert_eq!(tools[0]["name"], "create_note");
        assert_eq!(call["result"]["isError"], true);
        assert!(receipts.is_empty());
    }

    #[test]
    fn flashcards_need_front_back_and_quote_and_at_most_thirty_cards() {
        let card = json!({"front": "What is a sample?", "back": "A subset of the population.", "quote": "A sample is a subset"});
        let ok = invoke(&json!({"name": "create_flashcards", "arguments": {"title": "Sampling", "cards": [card]}}));
        assert_eq!(ok["structuredContent"]["kind"], "create_flashcards");
        let no_quote = invoke(&json!({"name": "create_flashcards", "arguments": {"title": "Sampling",
            "cards": [{"front": "Q", "back": "A"}]}}));
        assert_eq!(no_quote["isError"], true);
        let too_many = invoke(&json!({"name": "create_flashcards", "arguments": {"title": "Sampling",
            "cards": vec![card; FLASHCARD_MAX + 1]}}));
        assert_eq!(too_many["isError"], true);
    }

    #[test]
    fn quiz_authoring_rejects_a_single_question() {
        let quiz = invoke(&json!({
            "name": "create_quiz",
            "arguments": {
                "title": "Sampling",
                "instructions": "Choose an answer.",
                "questions": [{
                    "prompt": "What does a sample estimate?",
                    "choices": ["A population parameter", "The size of the alphabet"],
                    "correct_index": 0,
                    "feedback": "A sample can estimate a population parameter."
                }]
            }
        }));
        assert_eq!(quiz["isError"], true);
    }

    #[test]
    fn notes_and_questions_carry_drawable_diagrams() {
        let circle = json!({"kind": "geometry", "circle": {"centre": "O", "radius": 4},
            "points": [{"name": "A", "angle": 30}], "segments": [{"from": "O", "to": "A", "label": "r"}]});
        let note = invoke(&json!({"name": "create_note", "arguments": {
            "title": "Circles", "summary": "Radius.", "body": "## Picture\n\n[[diagram 1]]", "example": "Use r.",
            "diagrams": [circle]
        }}));
        assert_eq!(note["structuredContent"]["draft"]["diagrams"][0]["kind"], "geometry");
        let broken = invoke(&json!({"name": "create_note", "arguments": {
            "title": "Circles", "summary": "Radius.", "body": "Text", "example": "Use r.",
            "diagrams": [{"kind": "hologram"}]
        }}));
        assert_eq!(broken["isError"], true);
        assert!(broken["content"][0]["text"].as_str().unwrap().contains("Diagram 1"));
        let repaired = invoke(&json!({"name": "replace_questions", "arguments": {"questions": [{
            "number": 3, "prompt": "Which line is the radius?", "choices": ["OA", "AB"], "correct_index": 0,
            "feedback": "A radius joins the centre to the circle.", "evidence": ["E1"], "diagram": circle
        }]}}));
        assert_eq!(repaired["structuredContent"]["kind"], "replace_questions");
        let unknown_key = invoke(&json!({"name": "replace_questions", "arguments": {"questions": [{
            "number": 3, "prompt": "Q?", "choices": ["a", "b"], "correct_index": 0, "feedback": "F", "hint": "no"
        }]}}));
        assert_eq!(unknown_key["isError"], true);
    }

    #[test]
    fn creates_structured_notes_and_rejects_unavailable_capabilities() {
        let note = invoke(
            &json!({"name":"create_note","arguments":{"title":"Sampling","summary":"Use a sample to estimate a parameter.","body":"## Foundations\n\nStart by taking a small sample.","example":"Estimate a population mean."}}),
        );
        assert_eq!(note["structuredContent"]["draft"]["title"], "Sampling");
        let rich = invoke(&json!({
            "name": "create_note",
            "arguments": {
                "title": "Standard error",
                "summary": "Spread of the sample mean.",
                "body": "## Definition\n\n$$\\mathrm{SE}(\\bar{x}) = \\frac{s}{\\sqrt{n}}$$",
                "formulas": [{"latex": "\\mathrm{SE}(\\bar{x}) = \\frac{s}{\\sqrt{n}}", "meaning": "Standard error of the sample mean"}],
                "example": "With $s=10$ and $n=25$, $\\mathrm{SE} = 2$."
            }
        }));
        assert_eq!(rich["structuredContent"]["draft"]["formulas"][0]["meaning"], "Standard error of the sample mean");
        assert_eq!(
            invoke(&json!({"name":"create_note","arguments":{"title":"X","summary":"Y","body":"Explanation","example":"Z","unknown":"nope"}}))["isError"],
            true
        );
        assert_eq!(invoke(&json!({"name":"read_file"}))["isError"], true);
        assert_eq!(
            invoke(&json!({"name":"set_exam","arguments":{"minutes":0}}))["isError"],
            true
        );

        let roadmap = invoke(&json!({
            "name": "set_roadmap",
            "arguments": {
                "items": [
                    {"title": "Frames and Inertia", "summary": "Inertial frames and Newton's First Law.", "subtopics": ["Galilean relativity", "Inertial vs non-inertial frames", "Equilibrium vs rest"]},
                    {"title": "Momentum and Second Law", "summary": "Force as rate of change of momentum.", "subtopics": ["Linear momentum", "F = dp/dt vs F = ma", "Units and vector components"]},
                    {"title": "Action-Reaction Pairs", "summary": "Newton's Third Law and interaction pairs.", "subtopics": ["Identifying true pairs", "Why pairs never cancel on one body", "Tension and normal misconceptions"]}
                ]
            }
        }));
        assert_eq!(roadmap["structuredContent"]["kind"], "set_roadmap");

        let dup_roadmap = invoke(&json!({
            "name": "set_roadmap",
            "arguments": {
                "items": [
                    {"title": "Inertia", "summary": "A", "subtopics": ["1", "2", "3"]},
                    {"title": "  inertia ", "summary": "B", "subtopics": ["1", "2", "3"]},
                    {"title": "Friction", "summary": "C", "subtopics": ["1", "2", "3"]}
                ]
            }
        }));
        assert_eq!(dup_roadmap["isError"], true);

        // Summary 5 + core (1 + 380*5 + 1 formula) + Go deeper 60*5 + examples (3 + 70*4) = 2,490 words.
        let body = "## Theory\n\n".to_owned()
            + &"Detailed derivation and nuance paragraph. ".repeat(380)
            + "$$F = ma$$\n\n## Go deeper\n\n"
            + &"Extension material for strong students. ".repeat(60);
        let examples = "### Worked Example 1\n\n".to_owned() + &"Step-by-step calculation and check. ".repeat(70);
        let note = |body: &str| {
            invoke(&json!({
                "name": "create_note",
                "arguments": {
                    "title": "Newton's Second Law",
                    "summary": "Momentum rate and vector dynamics.",
                    "body": body,
                    "example": examples
                }
            }))
        };
        assert_eq!(note(&body)["structuredContent"]["kind"], "create_note");

        let long = note(&(body.clone() + &" Another sentence here.".repeat(20)));
        assert_eq!(long["isError"], true);
        let reason = long["content"][0]["text"].as_str().unwrap();
        assert!(reason.contains("the limit is 2500"), "{reason}");
        assert!(reason.contains("## Go deeper 360"), "{reason}");
    }
}

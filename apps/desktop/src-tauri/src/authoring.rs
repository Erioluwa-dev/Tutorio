use std::io::{self, BufRead, Write};
use std::path::Path;

use serde_json::{Map, Value, json};

use crate::acp_server::{read_frame, write_frame};

const TOOLS: [(&str, &str, &[&str], &[&str]); 5] = [
    (
        "create_note",
        "Draft a concept note with Markdown explanation, LaTeX formulas, and a worked example for PDF typesetting.",
        &["title", "summary", "example"],
        &["body", "formulas"],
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
];

pub fn run() -> io::Result<()> {
    let raw_sink = std::env::args_os()
        .nth(2)
        .or_else(|| std::env::var_os("TUTORIO_AUTHORING_RECEIPTS"));
    let mut sink = raw_sink.and_then(|path| {
        let path = std::fs::canonicalize(path).ok()?;
        let temp = std::fs::canonicalize(std::env::temp_dir()).ok()?;
        if !path.starts_with(temp) || path.file_name()? != "tutorio-authoring-receipts.jsonl" {
            return None;
        }
        std::fs::OpenOptions::new().append(true).open(path).ok()
    });
    serve(
        io::stdin().lock(),
        io::stdout().lock(),
        sink.as_mut().map(|file| file as &mut dyn Write),
    )
}

pub fn receipts(path: &Path) -> Result<Vec<Value>, String> {
    let file = std::fs::File::open(path)
        .map_err(|_| "The tutor did not return the requested artifacts.")?;
    let mut reader = io::BufReader::new(file);
    let mut frames = Vec::new();
    while let Some(frame) =
        read_frame(&mut reader).map_err(|_| "The artifacts exceeded the allowed size.")?
    {
        if frames.len() >= 32 {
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
    mut reader: impl BufRead,
    mut writer: impl Write,
    mut sink: Option<&mut dyn Write>,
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
            "tools/list" => Some(
                json!({"tools":TOOLS.map(|(name, description, fields, optional)| json!({
                    "name":name,"description":description,"inputSchema":schema(fields, optional)
                }))}),
            ),
            "tools/call" => {
                let mut result = invoke(params);
                if let Some(artifact) = result.get("structuredContent")
                    && let Some(log) = sink.as_deref_mut()
                    && write_frame(log, artifact).is_err()
                {
                    result = rejected("Tutorio could not retain this artifact.");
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

fn protocol(requested: &Value) -> &str {
    requested
        .as_str()
        .filter(|version| {
            ["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"].contains(version)
        })
        .unwrap_or("2025-11-25")
}

fn schema(fields: &[&str], optional: &[&str]) -> Value {
    let properties: Map<String, Value> = fields.iter().chain(optional.iter()).map(|name| {
        let description = match *name {
            "questions" => json!({
                "type":"array","minItems":1,"maxItems":30,"items":{"type":"object",
                    "required":["prompt","choices","correct_index","feedback"],
                    "properties":{"prompt":{"type":"string"},"choices":{"type":"array","items":{"type":"string"},"minItems":2,"maxItems":5},
                        "correct_index":{"type":"integer","minimum":0},"feedback":{"type":"string"}},
                    "additionalProperties":false}
            }),
            "formulas" => json!({
                "type":"array","minItems":0,"maxItems":8,
                "description":"Key mathematical formulas or symbolic definitions in LaTeX (without surrounding $ signs) with plain-language meaning.",
                "items":{"type":"object",
                    "required":["latex","meaning"],
                    "properties":{
                        "latex":{"type":"string","minLength":1,"maxLength":600},
                        "meaning":{"type":"string","minLength":1,"maxLength":400}
                    },
                    "additionalProperties":false}
            }),
            "body" => json!({
                "type":"string","minLength":1,"maxLength":8000,
                "description":"Clear Markdown study notes with ## subheadings, bullet points, tables where helpful, and inline ($...$) or block ($$...$$) LaTeX math."
            }),
            "rubric" => json!({"type":"array","minItems":1,"maxItems":5,"items":{"type":"string","minLength":1,"maxLength":400}}),
            "minutes" => json!({"type":"integer","minimum":1,"maximum":180}),
            _ => json!({"type":"string","minLength":1,"maxLength":3000}),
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

fn valid(field: &str, value: &Value) -> bool {
    match field {
        "minutes" => value
            .as_u64()
            .is_some_and(|minutes| (1..=180).contains(&minutes)),
        "body" => valid_text(value, 8000),
        "formulas" => value.as_array().is_some_and(|items| {
            items.len() <= 8
                && items.iter().all(|item| {
                    item.as_object().is_some_and(|obj| obj.len() == 2)
                        && valid_text(&item["latex"], 600)
                        && valid_text(&item["meaning"], 400)
                })
        }),
        "rubric" => value.as_array().is_some_and(|items| {
            (1..=5).contains(&items.len()) && items.iter().all(|item| valid_text(item, 400))
        }),
        "questions" => value.as_array().is_some_and(|items| {
            (1..=30).contains(&items.len())
                && items.iter().all(|item| {
                    let Some(choices) = item["choices"].as_array() else {
                        return false;
                    };
                    item.as_object().is_some_and(|object| object.len() == 4)
                        && (2..=5).contains(&choices.len())
                        && choices.iter().all(|choice| valid_text(choice, 800))
                        && item["correct_index"]
                            .as_u64()
                            .is_some_and(|index| index < choices.len() as u64)
                        && valid_text(&item["prompt"], 1400)
                        && valid_text(&item["feedback"], 1400)
                })
        }),
        _ => valid_text(value, 3000),
    }
}

fn valid_text(value: &Value, max: usize) -> bool {
    value
        .as_str()
        .is_some_and(|text| !text.trim().is_empty() && text.len() <= max)
}

fn rejected(message: &str) -> Value {
    json!({"content":[{"type":"text","text":message}],"isError":true})
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn creates_structured_notes_and_rejects_unavailable_capabilities() {
        let note = invoke(
            &json!({"name":"create_note","arguments":{"title":"Sampling","summary":"Use a sample to estimate a parameter.","example":"Estimate a population mean."}}),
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
            invoke(&json!({"name":"create_note","arguments":{"title":"X","summary":"Y","example":"Z","unknown":"nope"}}))["isError"],
            true
        );
        assert_eq!(invoke(&json!({"name":"read_file"}))["isError"], true);
        assert_eq!(
            invoke(&json!({"name":"set_exam","arguments":{"minutes":0}}))["isError"],
            true
        );
    }
}

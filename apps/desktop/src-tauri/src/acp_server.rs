use std::collections::HashSet;
use std::io::{self, BufRead, Write};

use contracts::EventId;
use rusqlite::{Connection, params};
use serde_json::{Value, json};
use time::OffsetDateTime;

use crate::{council, workspace::Workspace};

/// Largest single message: room for comprehensive chapters and 40 questions with diagrams.
const MAX_FRAME: usize = 2 * 1024 * 1024;
const SESSION_LIFETIME: i64 = 7 * 24 * 60 * 60;

pub fn run() -> Result<(), String> {
    let root = dirs::data_local_dir().ok_or("The local app data directory is unavailable.")?;
    let workspace = Workspace::open(&root.join("dev.erioluwa.tutorio.devmode").join("tutorio.db"))?;
    council::init(&workspace.connection()?)?;
    serve(&workspace, io::stdin().lock(), io::stdout().lock()).map_err(|error| error.to_string())
}

fn serve(
    workspace: &Workspace,
    mut reader: impl BufRead,
    mut writer: impl Write,
) -> io::Result<()> {
    initialize_sessions(&workspace.connection().map_err(io::Error::other)?)
        .map_err(io::Error::other)?;
    let mut sessions = HashSet::new();
    let mut initialized = false;
    while let Some(line) = read_frame(&mut reader)? {
        let request = match serde_json::from_slice::<Value>(&line) {
            Ok(request) if request["jsonrpc"] == "2.0" => request,
            _ => {
                write_frame(
                    &mut writer,
                    &json!({"jsonrpc":"2.0","id":null,"error":{"code":-32700,"message":"Invalid ACP request."}}),
                )?;
                continue;
            }
        };
        let Some(id) = request.get("id") else {
            continue;
        };
        let method = request["method"].as_str().unwrap_or("");
        let params = &request["params"];
        let result = match method {
            "initialize" => {
                initialized = true;
                Ok(
                    json!({"protocolVersion":1,"agentCapabilities":{"loadSession":false,"sessionCapabilities":{"resume":{}}},
                    "agentInfo":{"name":"tutorio-dev-mode","title":"Tutorio Dev Mode","version":env!("CARGO_PKG_VERSION")}}),
                )
            }
            _ if !initialized => Err("Initialize the ACP session first.".into()),
            "session/new" => {
                if sessions.len() >= 32 {
                    Err("This connection has too many sessions.".into())
                } else {
                    new_session(workspace).map(|session| {
                        sessions.insert(session);
                        json!({"sessionId":session})
                    })
                }
            }
            "session/resume" if sessions.len() < 32 => {
                serde_json::from_value::<EventId>(params["sessionId"].clone())
                    .map_err(|_| "This ACP session is unavailable.".into())
                    .and_then(|id| {
                        resume_session(workspace, id).map(|()| {
                            sessions.insert(id);
                            json!({})
                        })
                    })
            }
            "session/prompt" => match session(params, &sessions) {
                Ok(owner) => prompt(workspace, owner, params, &mut writer)?,
                Err(error) => Err(error),
            },
            "tutorio/handoff_status" => owned_id(params, &sessions, "handoffId")
                .and_then(|(owner, handoff)| council::handoff_result(workspace, owner, handoff)),
            "tutorio/register_reviewer" => session(params, &sessions).and_then(|owner| {
                council::peers::register(
                    workspace,
                    owner,
                    params["label"].as_str().unwrap_or(""),
                    params["provider"].as_str().unwrap_or(""),
                )
            }),
            "tutorio/next_review" => {
                session(params, &sessions).and_then(|owner| council::peers::poll(workspace, owner))
            }
            "tutorio/complete_review" => {
                owned_id(params, &sessions, "jobId").and_then(|(owner, job)| {
                    council::peers::complete(
                        workspace,
                        owner,
                        job,
                        params["answer"].as_str().unwrap_or(""),
                    )
                })
            }
            "tutorio/request_permission" => session(params, &sessions).and_then(|owner| {
                council::queue_permission(
                    workspace,
                    owner,
                    params["operation"].as_str().unwrap_or(""),
                    params["path"].as_str().unwrap_or(""),
                )
                .map(|request| json!({"requestId":request,"decision":"pending"}))
            }),
            "tutorio/execute_permission" => {
                owned_id(params, &sessions, "requestId").and_then(|(owner, request)| {
                    council::execute_permission(workspace, owner, request)
                })
            }
            "tutorio/permission_status" => {
                owned_id(params, &sessions, "requestId").and_then(|(owner, request)| {
                    council::permission_status(
                        workspace,
                        owner,
                        request,
                        params["consume"].as_bool().unwrap_or(false),
                    )
                })
            }
            _ => {
                write_frame(
                    &mut writer,
                    &json!({"jsonrpc":"2.0","id":id,"error":{"code":-32601,"message":"ACP method unavailable."}}),
                )?;
                continue;
            }
        };
        let response = match result {
            Ok(result) => json!({"jsonrpc":"2.0","id":id,"result":result}),
            Err(message) => {
                json!({"jsonrpc":"2.0","id":id,"error":{"code":-32602,"message":message}})
            }
        };
        write_frame(&mut writer, &response)?;
    }
    Ok(())
}

fn initialize_sessions(db: &Connection) -> Result<(), String> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS desktop_acp_sessions (
            id TEXT PRIMARY KEY, expires INTEGER NOT NULL
        );",
    )
    .map_err(session_error)
}

fn new_session(workspace: &Workspace) -> Result<EventId, String> {
    let db = workspace.connection()?;
    let current = OffsetDateTime::now_utc().unix_timestamp();
    let id = EventId::new();
    db.execute(
        "DELETE FROM desktop_acp_sessions WHERE expires < ?1",
        [current],
    )
    .map_err(session_error)?;
    let inserted = db
        .execute(
            "INSERT INTO desktop_acp_sessions (id, expires)
         SELECT ?1, ?2 WHERE (SELECT count(*) FROM desktop_acp_sessions WHERE expires >= ?3) < 512",
            params![id.to_string(), current + SESSION_LIFETIME, current],
        )
        .map_err(session_error)?;
    if inserted == 0 {
        return Err("Tutorio has too many recent local ACP sessions.".into());
    }
    Ok(id)
}

fn resume_session(workspace: &Workspace, id: EventId) -> Result<(), String> {
    let current = OffsetDateTime::now_utc().unix_timestamp();
    let known: bool = workspace
        .connection()?
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM desktop_acp_sessions WHERE id = ?1 AND expires >= ?2)",
            params![id.to_string(), current],
            |row| row.get(0),
        )
        .map_err(session_error)?;
    if !known {
        return Err("This ACP session is unavailable or expired.".into());
    }
    Ok(())
}

fn session_error(_: rusqlite::Error) -> String {
    "Tutorio could not open the local ACP session registry.".into()
}

fn prompt(
    workspace: &Workspace,
    owner: EventId,
    params: &Value,
    writer: &mut impl Write,
) -> io::Result<Result<Value, String>> {
    let Some(blocks) = params["prompt"].as_array() else {
        return Ok(Err("Send one or more text blocks.".into()));
    };
    if blocks
        .iter()
        .any(|block| block["type"] != "text" || !block["text"].is_string())
    {
        return Ok(Err("Tutorio accepts text-only ACP handoffs.".into()));
    }
    let text = blocks
        .iter()
        .filter_map(|block| block["text"].as_str())
        .collect::<Vec<_>>()
        .join("\n");
    let reply = if let Some(id) = text.strip_prefix("/status ") {
        match serde_json::from_value::<EventId>(Value::String(id.trim().into()))
            .map_err(|_| "Enter a valid handoff ID.".to_owned())
            .and_then(|id| council::handoff_result(workspace, owner, id))
        {
            Ok(status) => status.to_string(),
            Err(error) => return Ok(Err(error)),
        }
    } else {
        match council::queue_handoff(workspace, owner, text) {
            Ok(id) => format!(
                "Queued handoff {id}. Open Council in Tutorio to review it. Use /status {id} in this session to retrieve the result."
            ),
            Err(error) => return Ok(Err(error)),
        }
    };
    write_frame(
        writer,
        &json!({"jsonrpc":"2.0","method":"session/update","params":{"sessionId":owner,
        "update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":reply}}}}),
    )?;
    Ok(Ok(json!({"stopReason":"end_turn"})))
}

fn session(params: &Value, sessions: &HashSet<EventId>) -> Result<EventId, String> {
    serde_json::from_value::<EventId>(params["sessionId"].clone())
        .ok()
        .filter(|id| sessions.contains(id))
        .ok_or_else(|| "This ACP session is unavailable.".into())
}

fn owned_id(
    params: &Value,
    sessions: &HashSet<EventId>,
    key: &str,
) -> Result<(EventId, EventId), String> {
    let owner = session(params, sessions)?;
    let target = serde_json::from_value(params[key].clone()).map_err(|_| "Invalid request ID.")?;
    Ok((owner, target))
}

pub fn read_frame(reader: &mut impl BufRead) -> io::Result<Option<Vec<u8>>> {
    let mut frame = Vec::new();
    loop {
        let buffer = reader.fill_buf()?;
        if buffer.is_empty() {
            return Ok((!frame.is_empty()).then_some(frame));
        }
        let newline = buffer.iter().position(|byte| *byte == b'\n');
        let count = newline.map_or(buffer.len(), |index| index + 1);
        if frame.len() + count > MAX_FRAME {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "ACP request exceeds 64 KB.",
            ));
        }
        frame.extend_from_slice(&buffer[..count]);
        reader.consume(count);
        if newline.is_some() {
            return Ok(Some(frame));
        }
    }
}

pub fn write_frame(writer: &mut (impl Write + ?Sized), value: &Value) -> io::Result<()> {
    serde_json::to_writer(&mut *writer, value).map_err(io::Error::other)?;
    writer.write_all(b"\n")?;
    writer.flush()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn negotiates_acp_and_rejects_calls_from_unknown_sessions() {
        let directory = tempfile::tempdir().unwrap();
        let workspace = Workspace::open(&directory.path().join("test.db")).unwrap();
        council::init(&workspace.connection().unwrap()).unwrap();
        let request =
            json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":1}});
        let prompt = json!({"jsonrpc":"2.0","id":2,"method":"session/prompt",
            "params":{"sessionId":EventId::new(),"prompt":[{"type":"text","text":"Study the median."}]}});
        let input = format!("{request}\n{prompt}\n");
        let mut output = Vec::new();
        serve(&workspace, input.as_bytes(), &mut output).unwrap();
        let responses = String::from_utf8(output)
            .unwrap()
            .lines()
            .map(|response| serde_json::from_str::<Value>(response).unwrap())
            .collect::<Vec<_>>();
        assert_eq!(responses[0]["result"]["protocolVersion"], 1);
        assert_eq!(responses[1]["error"]["code"], -32602);
        let mut oversized = io::Cursor::new(vec![b'x'; MAX_FRAME + 1]);
        assert_eq!(
            read_frame(&mut oversized).unwrap_err().kind(),
            io::ErrorKind::InvalidData
        );
    }

    #[test]
    fn resumes_the_same_logical_session_across_connections() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("test.db");
        let workspace = Workspace::open(&path).unwrap();
        let db = workspace.connection().unwrap();
        council::init(&db).unwrap();
        initialize_sessions(&db).unwrap();
        let id = new_session(&workspace).unwrap();
        let handoff =
            council::queue_handoff(&workspace, id, "Review a synthetic study note.".into())
                .unwrap();
        drop(db);
        drop(workspace);
        let reopened = Workspace::open(&path).unwrap();
        let frames = [
            json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":1}}),
            json!({"jsonrpc":"2.0","id":2,"method":"session/resume","params":{"sessionId":id}}),
            json!({"jsonrpc":"2.0","id":3,"method":"tutorio/handoff_status","params":{"sessionId":id,"handoffId":handoff}}),
        ];
        let input = frames.map(|frame| frame.to_string()).join("\n");
        let mut output = Vec::new();
        serve(&reopened, input.as_bytes(), &mut output).unwrap();
        let responses: Vec<Value> = String::from_utf8(output)
            .unwrap()
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect();
        assert!(
            responses[0]["result"]["agentCapabilities"]["sessionCapabilities"]["resume"]
                .is_object()
        );
        assert!(responses[1]["result"].is_object());
        assert_eq!(responses[2]["result"]["status"], "queued");
    }
}

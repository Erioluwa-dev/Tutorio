use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, LazyLock, Mutex};
use super::probes::{Cache, State};

use serde_json::{Value, json};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

use crate::attachments::{self, ResolvedImage};
use crate::levels::{self, LimitWatch, Level, Limits};
use crate::run_events::{self, SessionObserver};

pub const AGENTS: [(&str, &str); 6] = [
    ("claude", "Claude Code"),
    ("codex", "Codex"),
    ("opencode", "OpenCode"),
    ("antigravity", "Antigravity"),
    ("gemini", "Gemini"),
    ("local", "Built-in verifier"),
];

use super::roles::LEAD_CAPABLE;

#[derive(Clone, Debug)]
struct Probe {
    primary: Option<(PathBuf, Option<(u32, u32, u32)>, String)>,
    fallback: Option<(PathBuf, Option<(u32, u32, u32)>, String)>,
}

static CLAUDE_COMPAT: LazyLock<Mutex<HashMap<(PathBuf, String), &'static str>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

static PROBE_CACHE: LazyLock<Arc<Cache<Probe>>> = LazyLock::new(Cache::new);
static PROBE_NOTIFY: LazyLock<Mutex<Option<Arc<dyn Fn() + Send + Sync>>>> =
    LazyLock::new(|| Mutex::new(None));
const PROBE_IDS: [&str; 5] = ["claude", "codex", "opencode", "antigravity", "gemini"];

pub fn install_probe_notifications(notify: impl Fn() + Send + Sync + 'static) {
    *PROBE_NOTIFY.lock().unwrap_or_else(|e| e.into_inner()) = Some(Arc::new(notify));
    start_probes();
}

fn start_probe(id: &'static str) {
    PROBE_CACHE.start(id, move || probe_agent(id), || {
        let callback = PROBE_NOTIFY.lock().unwrap_or_else(|e| e.into_inner()).clone();
        if let Some(callback) = callback { callback(); }
    });
}

pub fn start_probes() {
    for id in PROBE_IDS { start_probe(id); }
    start_probe("claude-legacy");
}

pub fn invalidate_cache() {
    PROBE_CACHE.invalidate();
    start_probes();
}

#[cfg(test)]
tokio::task_local! {
    static TEST_PROBES: HashMap<&'static str, Probe>;
}

#[cfg(test)]
pub(crate) async fn with_test_probes<T>(
    binaries: &[(&'static str, PathBuf)], work: impl Future<Output = T>,
) -> T {
    let probes = binaries.iter().map(|(id, path)| (*id, Probe {
        primary: Some((path.clone(), Some((2, 1, 112)), "test".into())),
        fallback: None,
    })).collect();
    TEST_PROBES.scope(probes, work).await
}

fn probe_state(id: &str) -> Option<State<Probe>> {
    #[cfg(test)]
    if let Ok(probes) = TEST_PROBES.try_with(Clone::clone) {
        return Some(State::Ready(probes.get(id).cloned().unwrap_or(Probe { primary: None, fallback: None })));
    }
    start_probes();
    let state = PROBE_CACHE.get(id);
    if id != "claude" { return state; }
    match (state, PROBE_CACHE.get("claude-legacy")) {
        (Some(State::Ready(mut primary)), Some(State::Ready(legacy))) => {
            if primary.primary.is_none() { primary.primary = legacy.primary; }
            else { primary.fallback = legacy.primary.filter(|fallback| primary.primary.as_ref().is_none_or(|p| p.0 != fallback.0)); }
            Some(State::Ready(primary))
        }
        (Some(State::Ready(primary)), Some(State::Pending)) if primary.primary.is_none() => Some(State::Pending),
        (state, _) => state,
    }
}

async fn selected_probe(id: &str) -> Option<Probe> {
    #[cfg(test)]
    if let Ok(probes) = TEST_PROBES.try_with(Clone::clone) {
        return probes.get(id).cloned();
    }
    let id = PROBE_IDS.into_iter().find(|candidate| *candidate == id)?;
    start_probe(id);
    loop {
        let value = tokio::task::spawn_blocking(move || PROBE_CACHE.wait(id)).await.ok()?;
        if let Some(mut probe) = value {
            if id == "claude" && probe.primary.is_none() {
                probe = legacy_probe().await.unwrap_or(probe);
            }
            return Some(probe);
        }
        start_probe(id);
    }
}

async fn legacy_probe() -> Option<Probe> {
    #[cfg(test)]
    if TEST_PROBES.try_with(|_| ()).is_ok() { return None; }
    start_probe("claude-legacy");
    loop {
        let value = tokio::task::spawn_blocking(|| PROBE_CACHE.wait("claude-legacy")).await.ok()?;
        if value.is_some() { return value; }
        start_probe("claude-legacy");
    }
}

fn probe_agent(agent: &str) -> Probe {
    match agent {
        "claude" | "claude-legacy" => Probe {
            primary: valid_executable(contracts::exe::find_program(agent))
                .and_then(|bin| probe_version(&bin)),
            fallback: None,
        },
        "antigravity" => Probe {
            primary: valid_executable(contracts::exe::find_program("agy"))
                .and_then(|bin| probe_version(&bin)),
            fallback: None,
        },
        "codex" | "opencode" | "gemini" => Probe {
            primary: valid_executable(contracts::exe::find_program(agent))
                .and_then(|bin| probe_version(&bin)),
            fallback: None,
        },
        _ => Probe {
            primary: None,
            fallback: None,
        },
    }
}

fn valid_executable(path: Option<PathBuf>) -> Option<PathBuf> {
    path.filter(|p| p.is_absolute())
}

fn probe_version(binary: &Path) -> Option<(PathBuf, Option<(u32, u32, u32)>, String)> {
    let mut command = std::process::Command::new(binary);
    command
        .arg("--version")
        .env("PATH", contracts::exe::effective_path())
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    use std::io::Read;
    use std::time::{Duration, Instant};
    let mut child = command.spawn().ok()?;
    let stdout = child.stdout.take()?;
    let stderr = child.stderr.take()?;
    let read = |stream: Box<dyn Read + Send>| {
        let (send, receive) = std::sync::mpsc::sync_channel(1);
        std::thread::spawn(move || {
            let mut bytes = Vec::new();
            let _ = stream.take(2048).read_to_end(&mut bytes);
            let _ = send.send(bytes);
        });
        receive
    };
    let out = read(Box::new(stdout));
    let err = read(Box::new(stderr));
    let deadline = Instant::now() + Duration::from_secs(5);
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Some(status),
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(20)),
            _ => { let _ = child.kill(); let _ = child.wait(); break None; }
        }
    };
    if !status.is_some_and(|status| status.success()) { return None; }
    let stdout_bytes = out.recv_timeout(deadline.saturating_duration_since(Instant::now())).ok()?;
    let stderr_bytes = err.recv_timeout(deadline.saturating_duration_since(Instant::now())).ok()?;
    let stdout = String::from_utf8_lossy(&stdout_bytes);
    let stderr = String::from_utf8_lossy(&stderr_bytes);
    let line = stdout
        .lines()
        .chain(stderr.lines())
        .map(str::trim)
        .find(|line| !line.is_empty())
        .unwrap_or("installed")
        .to_owned();
    let semver = parse_semver(&line);
    Some((binary.to_path_buf(), semver, line))
}

pub fn parse_semver(text: &str) -> Option<(u32, u32, u32)> {
    for token in text.split(|c: char| !(c.is_ascii_digit() || c == '.')) {
        let mut parts = token.trim_matches('.').split('.');
        if let (Some(a), Some(b), Some(c)) = (parts.next(), parts.next(), parts.next())
            && parts.next().is_none()
            && let (Ok(maj), Ok(min), Ok(pat)) = (a.parse(), b.parse(), c.parse())
        {
            return Some((maj, min, pat));
        }
    }
    None
}

pub fn is_lead_capable(agent: &str) -> bool {
    LEAD_CAPABLE.contains(&agent)
}

fn executable_found(agent: &str) -> bool {
    contracts::exe::find_program(if agent == "antigravity" { "agy" } else { agent }).is_some()
        || (agent == "claude" && contracts::exe::find_program("claude-legacy").is_some())
}

pub fn enabled(agent: &str) -> bool {
    if agent == "local" {
        return true;
    }
    if !is_lead_capable(agent) {
        return false;
    }
    match probe_state(agent) {
        Some(State::Ready(probe)) => probe.primary.is_some(),
        Some(State::Pending) => executable_found(agent),
        None => false,
    }
}

pub async fn enabled_after_probe(agent: &str) -> bool {
    if agent == "local" { return true; }
    is_lead_capable(agent) && selected_probe(agent).await.is_some_and(|probe| probe.primary.is_some())
}

pub fn default_roles() -> (String, Option<String>) {
    super::roles::defaults(|id| match probe_state(id) {
        Some(State::Ready(probe)) => probe.primary.is_some(),
        Some(State::Pending) => executable_found(id),
        None => false,
    })
}

pub fn view_entries() -> Vec<Value> {
    AGENTS
        .map(|(id, label)| {
            if id == "local" {
                return json!({
                    "id": id,
                    "label": label,
                    "installed": true,
                    "mode": "automatic",
                    "detail": "Checks the built-in pilot answer key offline. Cannot author or blind-check custom plans."
                });
            }
            let state = probe_state(id);
            if matches!(state, Some(State::Pending)) {
                return json!({"id": id, "label": label, "installed": false, "mode": "pending", "detail": "Checking CLI availability."});
            }
            let probe = match state { Some(State::Ready(ref probe)) => Some(probe), _ => None };
            let installed = probe.is_some_and(|p| p.primary.is_some())
                || (!is_lead_capable(id) && contracts::exe::find_program(if id == "antigravity" { "agy" } else { id }).is_some());
            let (mode, detail) = if is_lead_capable(id)
                && let Some(p) = probe.and_then(|p| p.primary.as_ref())
            {
                let version_note = &p.2;
                let fallback_note = probe
                    .and_then(|pr| pr.fallback.as_ref())
                    .map(|fb| format!(" Fallback ready ({}).", fb.2))
                    .unwrap_or_default();
                (
                    "automatic",
                    format!(
                        "Auto mode + multimodal vision ready ({version_note}). Shell, file, and web tools are disabled; limited to Tutorio tools.{fallback_note}"
                    ),
                )
            } else if installed {
                (
                    "restricted",
                    "Available for external ACP handoffs only.".into(),
                )
            } else {
                (
                    "unavailable",
                    "CLI not found or version check failed. External ACP-compatible clients can still connect.".into(),
                )
            };
            json!({
                "id": id,
                "label": label,
                "installed": installed,
                "mode": mode,
                "detail": detail,
            })
        })
        .to_vec()
}

pub async fn run(
    agent: &str,
    prompt: &str,
    tool: Option<&str>,
    images: &[ResolvedImage],
    level: Level,
) -> Result<(String, Vec<Value>), String> {
    run_with_model(agent, prompt, tool, images, level, None).await
}

pub async fn run_with_model(
    agent: &str,
    prompt: &str,
    tool: Option<&str>,
    images: &[ResolvedImage],
    level: Level,
    model: Option<&str>,
) -> Result<(String, Vec<Value>), String> {
    let probe = selected_probe(agent).await
        .filter(|_| is_lead_capable(agent))
        .ok_or_else(|| "This tutor is not available for unattended study requests.".to_owned())?;
    let primary = probe
        .primary
        .as_ref()
        .ok_or_else(|| format!("{} is not installed or could not start.", label_of(agent)))?;

    match agent {
        "claude" => {
            let key = (primary.0.clone(), primary.2.clone());
            let omitted = CLAUDE_COMPAT.lock().unwrap_or_else(|e| e.into_inner()).get(&key).copied();
            match run_claude(&primary.0, primary.1, prompt, tool, images, level, model, omitted).await {
                Err(error) if omitted.is_none() && error.starts_with("\0unsupported:") => {
                    let flag = if error.ends_with("--include-partial-messages") { "--include-partial-messages" }
                        else { "--permission-prompts" };
                    CLAUDE_COMPAT.lock().unwrap_or_else(|e| e.into_inner()).insert(key, flag);
                    if let Some(sink) = super::stream::sink() { sink(super::stream::Event::Reset); }
                    run_claude(&primary.0, primary.1, prompt, tool, images, level, model, Some(flag)).await
                        .map_err(|error| if error.starts_with("\0unsupported:") {
                            "Claude Code returned an error. Check that it is signed in and available.".into()
                        } else { error })
                }
                Err(error) if error.starts_with("\0unsupported:") => Err("Claude Code returned an error. Check that it is signed in and available.".into()),
                result => result,
            }
        }
        "codex" => run_codex(&primary.0, prompt, tool, images, level, model).await,
        "antigravity" => run_agy(&primary.0, prompt, tool, images, level, model).await,
        "opencode" => run_opencode(&primary.0, primary.1, prompt, tool, images, level, model).await,
        _ => Err("This tutor is not available for unattended study requests.".into()),
    }
}

/// A rede chat turn with study tools keeps the limits of an ordinary chat, not those of long authoring work.
/// The program agents start for study tools: this app. Live tests point it at a built app.
fn tool_program() -> Result<std::path::PathBuf, String> {
    #[cfg(test)]
    if let Some(path) = std::env::var_os("REDE_TOOL_PROGRAM") {
        return Ok(path.into());
    }
    std::env::current_exe().map_err(io_err)
}

fn is_rede_chat(tool: Option<&str>) -> bool {
    tool.is_some_and(|tool| tool.starts_with(crate::rede_tools::TOOL_PREFIX))
}

fn receipts_name(tool: Option<&str>) -> &'static str {
    if is_rede_chat(tool) { crate::rede_tools::RECEIPTS_FILE } else { "tutorio-authoring-receipts.jsonl" }
}

/// The arguments that start this binary's tool server for a run: the chat's study tools when `tool` names a study
/// context (`study:<path>`), otherwise the authoring server for that one tool. Both write receipts to `receipts`.
fn tool_server_args(tool: Option<&str>, receipts: &Path) -> Vec<String> {
    let receipts = receipts.to_string_lossy().into_owned();
    if let Some(context) = tool.and_then(|tool| tool.strip_prefix(crate::rede_tools::TOOL_PREFIX)) {
        return vec!["--rede-tools".into(), context.into(), receipts];
    }
    match tool.and_then(|tool| tool.strip_prefix(crate::study_tools::TOOL_PREFIX)) {
        Some(context) => vec!["--study-tools".into(), context.into(), receipts],
        None => vec!["--authoring-tools".into(), tool.unwrap_or_default().into(), receipts],
    }
}

fn label_of(agent: &str) -> &'static str {
    AGENTS
        .iter()
        .find(|(id, _)| *id == agent)
        .map(|(_, label)| *label)
        .unwrap_or("The selected tutor")
}

async fn run_claude(
    executable: &Path,
    version: Option<(u32, u32, u32)>,
    prompt: &str,
    tool: Option<&str>,
    images: &[ResolvedImage],
    level: Level,
    model: Option<&str>,
    omitted_flag: Option<&str>,
) -> Result<(String, Vec<Value>), String> {
    let authoring = tool.is_some();
    let directory = tempfile::tempdir().map_err(io_err)?;
    let receipts = directory.path().join(receipts_name(tool));
    let staged = if images.is_empty() {
        None
    } else {
        Some(attachments::stage_for_agent(directory.path(), images)?)
    };
    let mut arguments = claude::build_solver_args(model);
    if (version.is_some_and(|v| v < (2, 1, 259)) || omitted_flag == Some("--permission-prompts"))
        && let Some(idx) = arguments.iter().position(|arg| arg == "--permission-prompts")
    {
        arguments.drain(idx..=(idx + 1).min(arguments.len() - 1));
    }
    // Stream-json instead of one final object, so tool calls reach the Dev Mode trace as they happen.
    if let Some(index) = arguments.iter().position(|argument| argument == "--output-format") {
        if let Some(format) = arguments.get_mut(index + 1) {
            *format = "stream-json".into();
        }
        arguments.push("--verbose".into());
        if omitted_flag != Some("--include-partial-messages") { arguments.push("--include-partial-messages".into()); }
    }
    let session = run_events::current();
    let events_file = directory.path().join("tutorio-run-events.jsonl");
    let mut extra_env: Vec<(&str, std::ffi::OsString)> = Vec::new();
    if authoring || staged.is_some() {
        let current = tool_program()?;
        let index = arguments
            .iter()
            .position(|argument| argument == "--mcp-config")
            .ok_or("The authoring tool configuration is unavailable.")?;
        let current_str = current.to_string_lossy();
        let mut mcp_args: Vec<String> = Vec::new();
        let mut mcp_env = serde_json::Map::new();
        if authoring {
            std::fs::File::create(&receipts).map_err(io_err)?;
            let receipts_str = receipts.to_string_lossy().into_owned();
            mcp_args.extend(tool_server_args(tool, &receipts));
            mcp_env.insert("TUTORIO_AUTHORING_RECEIPTS".into(), json!(receipts_str));
            extra_env.push(("TUTORIO_AUTHORING_RECEIPTS", receipts.as_os_str().to_owned()));
            if let Some(scope) = &session {
                // The authoring server reports each tools/call here; the desktop follows the file.
                std::fs::File::create(&events_file).map_err(io_err)?;
                mcp_env.insert("TUTORIO_RUN_EVENTS".into(), json!(events_file.to_string_lossy()));
                mcp_env.insert("TUTORIO_RUN_PARENT".into(), json!(scope.parent));
            }
            if let Some((_, _, manifest)) = &staged {
                let manifest_str = manifest.to_string_lossy().into_owned();
                mcp_args.push(manifest_str.clone());
                mcp_env.insert("TUTORIO_VISION_IMAGES".into(), json!(manifest_str));
                extra_env.push(("TUTORIO_VISION_IMAGES", manifest.as_os_str().to_owned()));
            }
        } else if let Some((_, _, manifest)) = &staged {
            let manifest_str = manifest.to_string_lossy().into_owned();
            mcp_args.push("--vision-tools".into());
            mcp_args.push(manifest_str.clone());
            mcp_env.insert("TUTORIO_VISION_IMAGES".into(), json!(manifest_str));
            extra_env.push(("TUTORIO_VISION_IMAGES", manifest.as_os_str().to_owned()));
        }
        arguments[index + 1] = json!({
            "mcpServers": {
                "tutorio": {
                    "type": "stdio",
                    "command": current_str,
                    "args": mcp_args,
                    "env": mcp_env
                }
            }
        })
        .to_string();
        arguments.extend(["--allowedTools".into(), "mcp__tutorio__*".into()]);
    }
    arguments.extend(levels::args("claude", level));
    arguments.extend([
        "--disallowedTools".into(),
        "Bash,Read,Write,Edit,MultiEdit,Glob,Grep,WebFetch,WebSearch,Task,Agent".into(),
    ]);

    let mut observer = session.as_ref().map(|scope| {
        SessionObserver::new(scope, &scope.parent, (authoring).then(|| events_file.clone()))
    });
    let raw = spawn_and_collect(
        executable,
        &arguments,
        directory.path(),
        Some(prompt),
        &extra_env,
        &levels::limits(authoring && !is_rede_chat(tool)),
        "Claude Code",
        true,
        observer.as_mut(),
    )
    .await?;

    let reply = claude::parse_solver_output(run_events::claude_result_line(&raw).unwrap_or(&raw))
        .map_err(|_| "Claude Code did not return a usable answer.".to_owned())?;
    let artifacts = if authoring {
        crate::authoring::receipts(&receipts)?
    } else {
        Vec::new()
    };
    Ok((reply, artifacts))
}

async fn run_codex(
    executable: &Path,
    prompt: &str,
    tool: Option<&str>,
    images: &[ResolvedImage],
    level: Level,
    model: Option<&str>,
) -> Result<(String, Vec<Value>), String> {
    let authoring = tool.is_some();
    let directory = tempfile::tempdir().map_err(io_err)?;
    let receipts = directory.path().join(receipts_name(tool));
    let last_message = directory.path().join("tutorio-codex-last.txt");
    let staged = if images.is_empty() {
        None
    } else {
        Some(attachments::stage_for_agent(directory.path(), images)?)
    };

    let mut arguments: Vec<String> = vec![
        "exec".into(),
        "--ephemeral".into(),
        "--skip-git-repo-check".into(),
        "--ignore-user-config".into(),
        "--ignore-rules".into(),
        "-s".into(),
        "read-only".into(),
        "-c".into(),
        "approval_policy=\"never\"".into(),
        "-c".into(),
        "web_search=\"disabled\"".into(),
        "--disable".into(),
        "shell_tool".into(),
        "--disable".into(),
        "browser_use".into(),
        "--disable".into(),
        "computer_use".into(),
        "--disable".into(),
        "image_generation".into(),
        "--disable".into(),
        "apps".into(),
        "--disable".into(),
        "in_app_browser".into(),
        "-C".into(),
        directory.path().to_string_lossy().into_owned(),
        "-o".into(),
        last_message.to_string_lossy().into_owned(),
        "--color".into(),
        "never".into(),
    ];

    let stream_codex = super::stream::sink().is_some();
    arguments.push("--json".into());
    if let Some((_, ref staged_paths, _)) = staged {
        for image_path in staged_paths {
            arguments.push("-i".into());
            arguments.push(image_path.to_string_lossy().into_owned());
        }
    }

    let mut extra_env: Vec<(&str, std::ffi::OsString)> = Vec::new();
    if authoring || staged.is_some() {
        let current = tool_program()?;
        let cmd_toml = serde_json::to_string(&current.to_string_lossy()).map_err(io_err)?;
        let mut mcp_args: Vec<String> = Vec::new();
        if authoring {
            std::fs::File::create(&receipts).map_err(io_err)?;
            mcp_args.extend(tool_server_args(tool, &receipts));
            extra_env.push(("TUTORIO_AUTHORING_RECEIPTS", receipts.as_os_str().to_owned()));
            if let Some((_, _, ref manifest)) = staged {
                mcp_args.push(manifest.to_string_lossy().into_owned());
                extra_env.push(("TUTORIO_VISION_IMAGES", manifest.as_os_str().to_owned()));
            }
        } else if let Some((_, _, ref manifest)) = staged {
            mcp_args.push("--vision-tools".into());
            mcp_args.push(manifest.to_string_lossy().into_owned());
            extra_env.push(("TUTORIO_VISION_IMAGES", manifest.as_os_str().to_owned()));
        }
        let args_toml = serde_json::to_string(&mcp_args).map_err(io_err)?;
        arguments.extend([
            "-c".into(),
            format!("mcp_servers.tutorio.command={cmd_toml}"),
            "-c".into(),
            format!("mcp_servers.tutorio.args={args_toml}"),
            "-c".into(),
            "mcp_servers.tutorio.default_tools_approval_mode=\"approve\"".into(),
        ]);
    }
    if let Some(model) = model {
        arguments.extend(["--model".into(), model.into()]);
    }
    arguments.extend(levels::args("codex", level));
    arguments.push("-".into());

    let stdout = spawn_and_collect(
        executable,
        &arguments,
        directory.path(),
        Some(prompt),
        &extra_env,
        &levels::limits(authoring && !is_rede_chat(tool)),
        "Codex",
        false,
        None,
    )
    .await?;

    let reply = std::fs::read_to_string(&last_message)
        .ok()
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| {
            let events: Vec<Value> = stdout.lines().filter_map(|line| serde_json::from_str::<Value>(line).ok()).collect();
            let protocol = events.iter().any(|event| event.get("type").and_then(Value::as_str).is_some());
            if stream_codex { String::new() }
            else if protocol {
                events.iter().rev().find(|event| event["type"] == "result")
                    .and_then(|event| event["result"].as_str()).unwrap_or_default().trim().to_owned()
            } else { stdout.trim().to_owned() }
        });
    if reply.is_empty() {
        return Err("Codex did not return a usable answer.".into());
    }
    let artifacts = if authoring {
        crate::authoring::receipts(&receipts)?
    } else {
        Vec::new()
    };
    Ok((reply, artifacts))
}

async fn run_agy(
    executable: &Path,
    prompt: &str,
    tool: Option<&str>,
    images: &[ResolvedImage],
    level: Level,
    model: Option<&str>,
) -> Result<(String, Vec<Value>), String> {
    let authoring = tool.is_some();
    let directory = tempfile::tempdir().map_err(io_err)?;
    let workdir = std::fs::canonicalize(directory.path()).unwrap_or_else(|_| directory.path().to_path_buf());
    let receipts = workdir.join(receipts_name(tool));
    let staged = if images.is_empty() {
        None
    } else {
        Some(attachments::stage_for_agent(&workdir, images)?)
    };

    let mut allowed: Vec<String> = Vec::new();
    let mut extra_env: Vec<(&str, std::ffi::OsString)> = Vec::new();
    if authoring {
        std::fs::File::create(&receipts).map_err(io_err)?;
        let current = tool_program()?;
        let agents_dir = workdir.join(".agents");
        std::fs::create_dir_all(&agents_dir).map_err(io_err)?;
        let current_str = current.to_string_lossy();
        let receipts_str = receipts.to_string_lossy();
        let mut mcp_args = tool_server_args(tool, &receipts);
        if let Some((_, _, ref manifest)) = staged {
            mcp_args.push(manifest.to_string_lossy().into_owned());
            extra_env.push(("TUTORIO_VISION_IMAGES", manifest.as_os_str().to_owned()));
        }
        let mcp_cfg = json!({
            "mcpServers": {
                "tutorio_authoring": {
                    "command": current_str,
                    "args": mcp_args,
                    "env": { "TUTORIO_AUTHORING_RECEIPTS": receipts_str }
                }
            }
        });
        std::fs::write(
            agents_dir.join("mcp_config.json"),
            serde_json::to_vec(&mcp_cfg).map_err(io_err)?,
        )
        .map_err(io_err)?;
        allowed.push("mcp(tutorio_authoring/*)".into());
        extra_env.push(("TUTORIO_AUTHORING_RECEIPTS", receipts.as_os_str().to_owned()));
    }

    let mut deny: Vec<&str> = vec![
        "command(*)",
        "unsandboxed(*)",
        "write_file(*)",
        "read_url(*)",
        "execute_url(*)",
        "download_url(*)",
    ];
    let effective_prompt = if let Some((ref attach_dir, ref staged_paths, _)) = staged {
        allowed.push(format!("read_file({})", attach_dir.display()));
        let rel_list: Vec<String> = staged_paths
            .iter()
            .filter_map(|p| p.file_name().and_then(|n| n.to_str()))
            .map(|name| format!("attachments/{name}"))
            .collect();
        format!(
            "Learner-attached images staged in this workspace: {}. Inspect every listed image file with read_file before answering.\n\n{prompt}",
            rel_list.join(", ")
        )
    } else {
        deny.push("read_file(*)");
        prompt.to_owned()
    };

    let settings = json!({
        "agentMode": "accept-edits",
        "toolPermission": "request-review",
        "allowNonWorkspaceAccess": false,
        "permissions": {
            "allow": allowed,
            "deny": deny
        }
    });

    let timeout_flag = if authoring && !is_rede_chat(tool) { "870s" } else { "110s" };
    let stream_agy = super::stream::sink().is_some();
    let mut arguments: Vec<String> = vec![
        "--mode".into(),
        "accept-edits".into(),
        "--sandbox".into(),
        "--output-format".into(),
        if stream_agy { "stream-json" } else { "json" }.into(),
        "--disable-slash-commands".into(),
        "--settings".into(),
        settings.to_string(),
        "--print-timeout".into(),
        timeout_flag.into(),
    ];
    if let Some(model) = model {
        arguments.extend(["--model".into(), model.into()]);
    }
    arguments.extend(levels::args("antigravity", level));
    arguments.extend(["-p".into(), effective_prompt]);

    let raw = match spawn_and_collect(
        executable, &arguments, &workdir, None, &extra_env,
        &levels::limits(authoring && !is_rede_chat(tool)), "Antigravity", false, None,
    ).await {
        Err(error) if stream_agy && error == "\0unsupported:agy-stream-json" => {
            if let Some(sink) = super::stream::sink() { sink(super::stream::Event::Reset); }
            if let Some(index) = arguments.iter().position(|arg| arg == "--output-format") {
                arguments[index + 1] = "json".into();
            }
            spawn_and_collect(executable, &arguments, &workdir, None, &extra_env,
                &levels::limits(authoring && !is_rede_chat(tool)), "Antigravity", false, None).await.map_err(|error| {
                    if error.starts_with("\0unsupported:") { "Antigravity returned an error. Check that it is signed in and available.".into() } else { error }
                })?
        }
        Err(error) if error == "\0unsupported:agy-stream-json" => return Err("Antigravity returned an error. Check that it is signed in and available.".into()),
        result => result?,
    };

    let reply = parse_agy_output(&raw)?;
    let artifacts = if authoring {
        crate::authoring::receipts(&receipts)?
    } else {
        Vec::new()
    };
    Ok((reply, artifacts))
}

// OpenCode 2 can report a free usage limit when Code Mode is absent.
// Keep the wrapper available without granting any of its nested tools.
fn opencode_plain_config(config: &mut Value, version: Option<(u32, u32, u32)>, model: Option<&str>) {
    if !matches!(version, Some((2, _, _))) || model.is_some_and(|id| {
        !id.starts_with("opencode/") || !id.ends_with("-free")
    }) {
        return;
    }
    config["permission"]["execute"] = json!("allow");
    config["permissions"] = json!([
        {"action": "*", "resource": "*", "effect": "deny"},
        {"action": "execute", "resource": "*", "effect": "allow"}
    ]);
}

async fn run_opencode(
    executable: &Path,
    version: Option<(u32, u32, u32)>,
    prompt: &str,
    tool: Option<&str>,
    images: &[ResolvedImage],
    level: Level,
    model: Option<&str>,
) -> Result<(String, Vec<Value>), String> {
    let authoring = tool.is_some();
    let directory = tempfile::tempdir().map_err(io_err)?;
    let receipts = directory.path().join(receipts_name(tool));
    let config_file = directory.path().join("opencode.json");
    let staged = if images.is_empty() {
        None
    } else {
        Some(attachments::stage_for_agent(directory.path(), images)?)
    };

    let mut extra_env: Vec<(&str, std::ffi::OsString)> =
        vec![("OPENCODE_CONFIG", config_file.as_os_str().to_owned())];
    let (mcp, permission) = if authoring {
        std::fs::File::create(&receipts).map_err(io_err)?;
        let current = tool_program()?;
        let current_str = current.to_string_lossy().into_owned();
        let mut cmd = vec![current_str];
        cmd.extend(tool_server_args(tool, &receipts));
        if let Some((_, _, ref manifest)) = staged {
            cmd.push(manifest.to_string_lossy().into_owned());
            extra_env.push(("TUTORIO_VISION_IMAGES", manifest.as_os_str().to_owned()));
        }
        extra_env.push(("TUTORIO_AUTHORING_RECEIPTS", receipts.as_os_str().to_owned()));
        (
            json!({
                "tutorio": {
                    "type": "local",
                    "command": cmd,
                    "enabled": true
                }
            }),
            json!({
                "*": "deny",
                "tutorio*": "allow"
            }),
        )
    } else if let Some((_, _, ref manifest)) = staged {
        let current = tool_program()?;
        let current_str = current.to_string_lossy().into_owned();
        let manifest_str = manifest.to_string_lossy().into_owned();
        extra_env.push(("TUTORIO_VISION_IMAGES", manifest.as_os_str().to_owned()));
        (
            json!({
                "tutorio": {
                    "type": "local",
                    "command": [current_str, "--vision-tools", manifest_str],
                    "enabled": true
                }
            }),
            json!({
                "*": "deny",
                "tutorio*": "allow"
            }),
        )
    } else {
        (json!({}), json!({ "*": "deny" }))
    };

    let mut config = json!({
        "$schema": "https://opencode.ai/config.json",
        "mcp": mcp,
        "tools": {
            "bash": false,
            "edit": false,
            "write": false,
            "read": false,
            "glob": false,
            "grep": false,
            "list": false,
            "webfetch": false,
            "websearch": false,
            "patch": false,
            "todowrite": false,
            "todoread": false,
            "task": false
        },
        "permission": permission
    });
    if !authoring && staged.is_none() {
        opencode_plain_config(&mut config, version, model);
    }
    std::fs::write(&config_file, serde_json::to_vec(&config).map_err(io_err)?).map_err(io_err)?;

    let mut arguments: Vec<String> = vec!["run".into(), "--format".into(), "json".into()];
    if let Some((_, ref staged_paths, _)) = staged {
        for image_path in staged_paths {
            arguments.push("-f".into());
            arguments.push(image_path.to_string_lossy().into_owned());
        }
    }
    if let Some(model) = model {
        arguments.extend(["--model".into(), model.into()]);
    }
    arguments.extend(levels::args("opencode", level));
    arguments.push(prompt.into());

    let raw = spawn_and_collect(
        executable,
        &arguments,
        directory.path(),
        None,
        &extra_env,
        &levels::limits(authoring && !is_rede_chat(tool)),
        "OpenCode",
        false,
        None,
    )
    .await?;

    let reply = parse_opencode_output(&raw)?;
    let artifacts = if authoring {
        crate::authoring::receipts(&receipts)?
    } else {
        Vec::new()
    };
    Ok((reply, artifacts))
}

/// Reads the agent's stdout. Plain output is capped as a whole. A stream-json session is a long trace around a small
/// answer, so only each line is capped, and only the result line is kept and returned: the cap guards the answer,
/// not the length of the trace (the time limit bounds that).
async fn read_capped<R: tokio::io::AsyncRead + Unpin>(
    mut stream: R,
    max_bytes: u64,
    stream_json: bool,
    mut observer: Option<&mut SessionObserver>,
    mut watch: Option<&mut LimitWatch>,
    provider: Option<super::stream::Provider>,
    mut activity: Option<&mut bool>,
) -> Result<Vec<u8>, std::io::Error> {
    let too_long = || std::io::Error::other("response too long");
    // A single line past the cap is a size limit like the others, so the Run pane says why.
    let line_too_long = || {
        run_events::limit_step(&format!("Stopped because one line of the agent's output passed {max_bytes} bytes, the cap on a response."));
        too_long()
    };
    let mut raw = Vec::new();
    let mut line: Vec<u8> = Vec::new();
    let mut result: Vec<u8> = Vec::new();
    let mut chunk = [0u8; 8192];
    let mut parser = provider.map(super::stream::Parser::new);
    let mut dispatcher = provider.and_then(|_| super::stream::sink()).map(super::stream::Dispatcher::new);
    let track_activity = activity.is_some();
    let mut process_line = |line: &mut Vec<u8>, result: &mut Vec<u8>, watch: Option<&mut LimitWatch>, dispatcher: &mut Option<super::stream::Dispatcher>| {
        if let Ok(text) = std::str::from_utf8(line) {
            if let Some(watcher) = watch { watcher.line(text); }
            let has_activity = match provider {
                Some(super::stream::Provider::Claude) => super::stream::claude_has_activity(text),
                Some(super::stream::Provider::Antigravity) => serde_json::from_str::<Value>(text).ok().is_some_and(|v| {
                    let step = v.get("step_update").unwrap_or(&v);
                    (v["type"] == "step_update" && step["step_type"] == "agent_response" && step["text_delta"].as_str().is_some_and(|s| !s.is_empty()))
                        || step["step_type"].as_str().is_some_and(|kind| kind.contains("tool"))
                        || v["type"].as_str().is_some_and(|kind| kind.contains("tool"))
                        || v["response"].as_str().is_some_and(|text| !text.is_empty())
                        || v.pointer("/result/response").and_then(Value::as_str).is_some_and(|text| !text.is_empty())
                }),
                _ => false,
            };
            if has_activity { if let Some(activity) = activity.as_deref_mut() { *activity = true; } }
            if let (Some(parser), Some(dispatcher)) = (parser.as_mut(), dispatcher.as_mut()) {
                for event in parser.line(text) { dispatcher.push(event); }
            }
            if stream_json && run_events::claude_result_line(text).is_some() {
                *result = std::mem::take(line);
            }
        }
        line.clear();
    };
    loop {
        let deadline = dispatcher.as_ref().and_then(|d| d.deadline());
        let read = if let Some(deadline) = deadline {
            tokio::select! {
                biased;
                _ = tokio::time::sleep_until(deadline) => {
                    if let Some(dispatcher) = dispatcher.as_mut() { dispatcher.flush(); }
                    continue;
                }
                result = stream.read(&mut chunk) => result?,
            }
        } else { stream.read(&mut chunk).await? };
        if read == 0 { break; }
        if let Some(watcher) = observer.as_deref_mut() { watcher.feed(&chunk[..read]); }
        if !stream_json {
            raw.extend_from_slice(&chunk[..read]);
            if raw.len() as u64 > max_bytes { return Err(too_long()); }
            if dispatcher.is_none() && !track_activity { continue; }
        }
        for piece in chunk[..read].split_inclusive(|&byte| byte == b'\n') {
            line.extend_from_slice(piece);
            if line.len() as u64 > max_bytes + 1 { return Err(line_too_long()); }
            if piece.ends_with(b"\n") {
                process_line(&mut line, &mut result, watch.as_deref_mut(), &mut dispatcher);
                if watch.as_deref().is_some_and(|watcher| watcher.hit.is_some()) {
                    return Err(std::io::Error::other("run limit reached"));
                }
            }
        }
    }
    if !line.is_empty() { process_line(&mut line, &mut result, watch, &mut dispatcher); }
    if let Some(dispatcher) = dispatcher.as_mut() { dispatcher.flush(); }
    if stream_json { Ok(result) } else { Ok(raw) }
}

// A cancelled future must stop and reap the child even when stdout is still open.
struct ChildGuard(Option<tokio::process::Child>);

impl Drop for ChildGuard {
    fn drop(&mut self) {
        if let Some(mut child) = self.0.take() {
            let _ = child.start_kill();
            if let Ok(runtime) = tokio::runtime::Handle::try_current() {
                runtime.spawn(async move { let _ = child.wait().await; });
            }
        }
    }
}

#[allow(clippy::too_many_arguments, reason = "one spawn path shared by every agent; the observer is the only optional part")]
async fn spawn_and_collect(
    executable: &Path,
    arguments: &[String],
    workdir: &Path,
    stdin_prompt: Option<&str>,
    extra_env: &[(&str, std::ffi::OsString)],
    limits: &Limits,
    display_name: &str,
    stream_json: bool,
    mut observer: Option<&mut SessionObserver>,
) -> Result<String, String> {
    let mut command = tokio::process::Command::new(executable);
    command
        .args(arguments)
        .current_dir(workdir)
        .env_clear()
        .env("PATH", contracts::exe::effective_path())
        .stdin(if stdin_prompt.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

    for key in [
        "PATHEXT",
        "SystemRoot",
        "SystemDrive",
        "WINDIR",
        "USERPROFILE",
        "APPDATA",
        "LOCALAPPDATA",
        "ProgramFiles",
        "ProgramFiles(x86)",
        "ProgramData",
        "COMSPEC",
        "HOMEDRIVE",
        "HOMEPATH",
        "HOME",
        "USER",
        "LOGNAME",
        "TEMP",
        "TMP",
        "TMPDIR",
        "XDG_CONFIG_HOME",
        "XDG_DATA_HOME",
        "XDG_STATE_HOME",
        "CODEX_HOME",
        "ANTHROPIC_API_KEY",
        "OPENAI_API_KEY",
        "GEMINI_API_KEY",
        // Without a desktop keyring, Antigravity finds its saved login only when this is set.
        "AGY_CLI_FORCE_FILE_TOKEN_STORAGE",
    ] {
        if let Some(value) = std::env::var_os(key) {
            command.env(key, value);
        }
    }
    for (key, value) in extra_env {
        command.env(key, value);
    }
    #[cfg(windows)]
    command.creation_flags(0x08000000);

    let mut child = ChildGuard(Some(command
        .spawn()
        .map_err(|_| format!("Tutorio could not start {display_name}."))?));
    let maybe_input = child.0.as_mut().unwrap().stdin.take();
    let stream = child.0.as_mut().unwrap()
        .stdout
        .take()
        .ok_or_else(|| format!("{display_name} output is unavailable."))?;
    let mut stderr = child.0.as_mut().unwrap().stderr.take().ok_or_else(|| format!("{display_name} output is unavailable."))?;
    let mut activity = false;

    // Turns and tool output are read from the stream, so only a stream-json session can be watched for them.
    let mut watch = stream_json.then(|| LimitWatch::new(limits));
    let result = tokio::time::timeout(limits.time, async {
        let output = async {
            if let (Some(mut input), Some(text)) = (maybe_input, stdin_prompt) {
                if let Err(error) = input.write_all(text.as_bytes()).await {
                    if error.kind() != std::io::ErrorKind::BrokenPipe { return Err(error); }
                }
                drop(input);
            }
            let provider = match display_name {
                "Claude Code" => Some(super::stream::Provider::Claude),
                "Codex" => Some(super::stream::Provider::Codex),
                "OpenCode" => Some(super::stream::Provider::OpenCode),
                "Antigravity" => Some(super::stream::Provider::Antigravity),
                _ => None,
            };
            let track = matches!(display_name, "Claude Code" | "Antigravity").then_some(&mut activity);
            let raw = read_capped(stream, limits.max_response_bytes, stream_json, observer.as_deref_mut(), watch.as_mut(), provider, track).await?;
            let status = child.0.as_mut().unwrap().wait().await?;
            child.0.take();
            Ok::<_, std::io::Error>((status, raw))
        };
        let diagnostic = async {
            let mut captured = Vec::new();
            let mut chunk = [0u8; 1024];
            loop {
                let size = stderr.read(&mut chunk).await?;
                if size == 0 { break; }
                let keep = size.min(4096_usize.saturating_sub(captured.len()));
                captured.extend_from_slice(&chunk[..keep]);
            }
            Ok::<_, std::io::Error>(captured)
        };
        let ((status, raw), diagnostic) = tokio::try_join!(output, diagnostic)?;
        Ok::<_, std::io::Error>((status, raw, diagnostic))
    }).await;
    // Close calls the session left open, whether it ended, failed or timed out.
    if let Some(watcher) = observer {
        watcher.finish();
    }
    // The child is dropped (and killed) with the future on a limit; the step records why it was stopped.
    if let Some(hit) = watch.and_then(|watcher| watcher.hit) {
        run_events::limit_step(&hit.reason());
        return Err(format!("{display_name} was stopped. {}", hit.reason()));
    }
    if result.is_err() {
        run_events::limit_step(&levels::LimitHit::Time(limits.time).reason());
    }
    let result = result
        .map_err(|_| format!("{display_name} did not answer before the time limit."))?
        .map_err(|_| format!("{display_name} could not complete the request."))?;

    if !result.0.success() {
        if display_name == "Claude Code" && !activity {
            if let Some(flag) = refused_claude_flag(&result.2)
                && arguments.iter().any(|argument| argument == flag)
            {
                return Err(format!("\0unsupported:{flag}"));
            }
        }
        if display_name == "Antigravity" && !activity && arguments.iter().any(|argument| argument == "stream-json") && refused_agy_stream(&result.2) {
            return Err("\0unsupported:agy-stream-json".into());
        }
        return Err(failure_message(display_name, &String::from_utf8_lossy(&result.1)));
    }
    String::from_utf8(result.1).map_err(|_| format!("{display_name} returned an invalid response."))
}

fn refused_claude_flag(stderr: &[u8]) -> Option<&'static str> {
    let text = String::from_utf8_lossy(stderr).to_ascii_lowercase();
    if !(text.contains("unknown option") || text.contains("unknown argument")
        || text.contains("unrecognized option") || text.contains("unrecognized argument")
        || text.contains("unexpected argument") || text.contains("no such option")) { return None; }
    ["--include-partial-messages", "--permission-prompts"].into_iter().find(|flag| text.contains(flag))
}

fn refused_agy_stream(stderr: &[u8]) -> bool {
    let text = String::from_utf8_lossy(stderr).to_ascii_lowercase();
    text.contains("stream-json") && (text.contains("invalid") || text.contains("unknown")
        || text.contains("unrecognized") || text.contains("unsupported"))
}

/// Explains a failed run. A used-up allowance is named as such, because checking the sign-in would not help.
fn failure_message(display_name: &str, raw: &str) -> String {
    if display_name == "OpenCode" && raw.lines().any(|line| {
        serde_json::from_str::<Value>(line).is_ok_and(|event| event["error"]["type"] == "provider.no-route")
    }) {
        return "OpenCode cannot use this model. Refresh the model list and choose another model.".into();
    }
    let limit = raw.lines().filter_map(|line| serde_json::from_str::<Value>(line.trim()).ok()).find_map(|event| {
        let error = event.get("error")?;
        let message = error.get("message").and_then(Value::as_str).unwrap_or_default().to_ascii_lowercase();
        let limited = error.get("status").and_then(Value::as_u64) == Some(429)
            || message.contains("usage limit") || message.contains("rate limit");
        limited.then(|| error.get("retryAfterMs").and_then(Value::as_u64))
    });
    match limit {
        Some(Some(wait)) => format!(
            "{display_name} has reached its usage limit. Try again in about {} min, or choose another agent.",
            wait.div_ceil(60_000).max(1)
        ),
        Some(None) => format!("{display_name} has reached its usage limit. Try again later, or choose another agent."),
        None => format!("{display_name} returned an error. Check that it is signed in and available."),
    }
}

pub fn parse_agy_output(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    let parsed: Value = serde_json::from_str(trimmed)
        .or_else(|_| trimmed.lines().rev().filter_map(|line| serde_json::from_str::<Value>(line.trim()).ok())
            .find(|value| value.get("type").and_then(Value::as_str) == Some("result") || value.get("response").is_some())
            .ok_or(()))
        .map_err(|_| "Antigravity returned output that was not valid JSON.".to_owned())?;
    let streamed = parsed.get("type").and_then(Value::as_str) == Some("result");
    let result = parsed.get("result").filter(|value| value.is_object()).unwrap_or(&parsed);
    let status = result.get("status").and_then(Value::as_str);
    if (streamed && !status.is_some_and(|status| status.eq_ignore_ascii_case("success")))
        || status.is_some_and(|status| !status.eq_ignore_ascii_case("success"))
        || result.get("is_error").and_then(Value::as_bool) == Some(true)
    {
        return Err("Antigravity reported a failed turn.".into());
    }
    result.get("response").or_else(|| result.get("result"))
        .and_then(Value::as_str).map(|s| s.trim().to_owned()).filter(|s| !s.is_empty())
        .ok_or_else(|| "Antigravity did not return a usable answer.".into())
}

pub fn parse_opencode_output(raw: &str) -> Result<String, String> {
    let mut collected = String::new();
    let mut parts = HashMap::<String, String>::new();
    for line in raw.lines() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        if let Ok(event) = serde_json::from_str::<Value>(line) {
            if event.get("type").and_then(Value::as_str) == Some("text")
                && let Some(chunk) = event
                    .pointer("/part/text")
                    .or_else(|| event.get("text"))
                    .and_then(Value::as_str)
            {
                if let Some(id) = event.pointer("/part/id").and_then(Value::as_str) {
                    let previous = parts.entry(id.to_owned()).or_default();
                    if let Some(delta) = chunk.strip_prefix(previous.as_str()) {
                        collected.push_str(delta);
                        *previous = chunk.to_owned();
                    }
                } else {
                    collected.push_str(chunk);
                }
            } else if collected.is_empty()
                && let Some(direct) = event
                    .get("response")
                    .or_else(|| event.get("result"))
                    .and_then(Value::as_str)
            {
                collected.push_str(direct);
            }
        }
    }
    let trimmed = collected.trim().to_owned();
    if trimmed.is_empty() {
        Err("OpenCode did not return a usable answer.".into())
    } else {
        Ok(trimmed)
    }
}

/// Strips optional Markdown code fences or surrounding commentary from a JSON response so
/// solver/checker replies from any provider parse reliably.
pub fn extract_json_payload(reply: &str) -> &str {
    let trimmed = reply.trim();
    if let Some(rest) = trimmed.strip_prefix("```") {
        let after_lang = rest
            .split_once('\n')
            .map(|(_, body)| body)
            .unwrap_or(rest);
        if let Some(inner) = after_lang.strip_suffix("```") {
            return inner.trim();
        }
    }
    if (serde_json::from_str::<Value>(trimmed).is_err())
        && let (Some(start), Some(end)) = (trimmed.find('['), trimmed.rfind(']'))
        && start < end
    {
        let candidate = &trimmed[start..=end];
        if serde_json::from_str::<Value>(candidate).is_ok() {
            return candidate;
        }
    }
    trimmed
}

fn io_err(_: impl std::fmt::Display) -> String {
    "Tutorio could not prepare the isolated tutor workspace.".into()
}

#[cfg(test)]
mod tests {
    #[test]
    fn rede_tool_server_receives_snapshot_and_receipt_paths() {
        let args = super::tool_server_args(Some("rede:/tmp/context.json"), std::path::Path::new("/tmp/receipts.jsonl"));
        assert_eq!(args, ["--rede-tools", "/tmp/context.json", "/tmp/receipts.jsonl"]);
    }

    use super::*;

    async fn capped(input: &[u8], max: u64, stream: bool) -> Result<Vec<u8>, std::io::Error> {
        read_capped(input, max, stream, None, None, None, None).await
    }

    #[test]
    #[cfg(unix)]
    fn slow_agent_version_does_not_delay_fast_agent_and_checks_are_shared() {
        use std::os::unix::fs::PermissionsExt;
        use std::time::{Duration, Instant};
        let dir = tempfile::tempdir().unwrap();
        let slow = dir.path().join("agy");
        let fast = dir.path().join("claude");
        let count = dir.path().join("count");
        std::fs::write(&slow, "#!/bin/sh\nsleep 3\necho 1.0.0\n").unwrap();
        std::fs::write(&fast, format!("#!/bin/sh\necho x >> '{}'\necho 2.1.0\n", count.display())).unwrap();
        for path in [&slow, &fast] {
            std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        let cache = Cache::new();
        cache.start("agy", move || probe_version(&slow), || {});
        for _ in 0..2 {
            let fast = fast.clone();
            cache.start("claude", move || probe_version(&fast), || {});
        }
        let start = Instant::now();
        assert!(cache.wait("claude").unwrap().is_some());
        assert!(start.elapsed() < Duration::from_secs(2));
        assert_eq!(std::fs::read_to_string(count).unwrap().lines().count(), 1);
    }

    #[test]
    #[cfg(unix)]
    fn version_check_kills_a_stalled_process() {
        use std::os::unix::fs::PermissionsExt;
        use std::time::{Duration, Instant};
        let dir = tempfile::tempdir().unwrap();
        let slow = dir.path().join("slow");
        std::fs::write(&slow, "#!/bin/sh\nexec sleep 30\n").unwrap();
        std::fs::set_permissions(&slow, std::fs::Permissions::from_mode(0o755)).unwrap();
        let start = Instant::now();
        assert!(probe_version(&slow).is_none());
        assert!(start.elapsed() < Duration::from_secs(7));
    }

    #[tokio::test]
    async fn stream_delivers_split_utf8_before_eof() {
        use super::super::stream::{self, Event, Provider, Sink};
        use std::sync::{Arc, Mutex};
        let (mut writer, reader) = tokio::io::duplex(1024);
        let (send, receive) = tokio::sync::oneshot::channel();
        let sender = Arc::new(Mutex::new(Some(send)));
        let sink: Sink = Arc::new(move |event| {
            if let Event::Delta(text) = event {
                if let Some(send) = sender.lock().unwrap().take() { let _ = send.send(text); }
            }
        });
        let run = stream::within(sink, async {
            read_capped(reader, 1024, true, None, None, Some(Provider::Claude), None).await.unwrap()
        });
        let drive = async {
            let line = "{\"type\":\"stream_event\",\"event\":{\"delta\":{\"type\":\"text_delta\",\"text\":\"café\"}}}\n";
            let split = line.find('é').unwrap() + 1;
            writer.write_all(&line.as_bytes()[..split]).await.unwrap();
            writer.write_all(&line.as_bytes()[split..]).await.unwrap();
            assert_eq!(tokio::time::timeout(std::time::Duration::from_secs(2), receive).await.unwrap().unwrap(), "café");
            writer.write_all(b"{\"type\":\"result\",\"result\":\"final\"}\n").await.unwrap();
            drop(writer);
        };
        let (result, ()) = tokio::join!(run, drive);
        assert_eq!(std::str::from_utf8(&result).unwrap(), "{\"type\":\"result\",\"result\":\"final\"}\n");
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn claude_retries_only_flag_refusal_before_text() {
        use std::os::unix::fs::PermissionsExt;
        use std::sync::{Arc, Mutex};
        use super::super::stream::{self, Event, Sink};
        let dir = tempfile::tempdir().unwrap();
        let binary = dir.path().join("claude");
        let count = dir.path().join("count");
        let script = format!(r##"#!/bin/sh
printf 'x\n' >> '{}'
case " $* " in
  *" --include-partial-messages "*) printf '%s\n' "error: unknown option '--include-partial-messages'" >&2; exit 2 ;;
esac
printf '%s\n' '{{"type":"result","is_error":false,"result":"final"}}'
"##, count.display());
        std::fs::write(&binary, script).unwrap();
        std::fs::set_permissions(&binary, std::fs::Permissions::from_mode(0o755)).unwrap();
        let events = Arc::new(Mutex::new(Vec::new()));
        let saved = Arc::clone(&events);
        let sink: Sink = Arc::new(move |event| saved.lock().unwrap().push(event));
        let result = with_test_probes(&[("claude", binary.clone())], stream::within(sink, run_with_model("claude", "hello", None, &[], Level::Auto, None))).await;
        assert_eq!(result.unwrap().0, "final");
        assert_eq!(std::fs::read_to_string(&count).unwrap().lines().count(), 2);
        assert!(events.lock().unwrap().iter().any(|e| matches!(e, Event::Reset)));

        let after_text = dir.path().join("after-text");
        let count2 = dir.path().join("count2");
        let script = format!(r##"#!/bin/sh
printf 'x\n' >> '{}'
printf '%s\n' '{{"type":"stream_event","event":{{"delta":{{"type":"text_delta","text":"hi"}}}}}}'
printf '%s\n' "error: unknown option '--include-partial-messages'" >&2
exit 2
"##, count2.display());
        std::fs::write(&after_text, script).unwrap();
        std::fs::set_permissions(&after_text, std::fs::Permissions::from_mode(0o755)).unwrap();
        let result = with_test_probes(&[("claude", after_text)], run_with_model("claude", "hello", None, &[], Level::Auto, None)).await;
        assert!(result.is_err());
        assert_eq!(std::fs::read_to_string(count2).unwrap().lines().count(), 1);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn codex_final_file_wins_over_the_streamed_preview() {
        use std::os::unix::fs::PermissionsExt;
        use std::sync::{Arc, Mutex};
        use super::super::stream::{self, Event, Sink};
        let dir = tempfile::tempdir().unwrap();
        let binary = dir.path().join("codex");
        std::fs::write(&binary, r##"#!/bin/sh
while [ "$#" -gt 0 ]; do
  if [ "$1" = "-o" ]; then shift; output="$1"; fi
  shift
done
cat >/dev/null
printf '%s\n' '{"type":"item.completed","item":{"type":"agent_message","text":"preview"}}'
printf '%s' 'final answer' > "$output"
"##).unwrap();
        std::fs::set_permissions(&binary, std::fs::Permissions::from_mode(0o755)).unwrap();
        let events = Arc::new(Mutex::new(Vec::new()));
        let saved = Arc::clone(&events);
        let sink: Sink = Arc::new(move |event| saved.lock().unwrap().push(event));
        let answer = stream::within(sink, run_test_executable("codex", &binary, "hello", Level::Auto, None)).await.unwrap();
        assert_eq!(answer.0, "final answer");
        assert!(events.lock().unwrap().iter().any(|event| matches!(event, Event::Delta(text) if text == "preview")));
        std::fs::write(&binary, r##"#!/bin/sh
cat >/dev/null
printf '%s\n' '{"type":"item.completed","item":{"type":"agent_message","text":"preview"}}'
"##).unwrap();
        let sink: Sink = Arc::new(|_| {});
        assert!(stream::within(sink, run_test_executable("codex", &binary, "hello", Level::Auto, None)).await.is_err());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn agy_falls_back_when_stream_format_is_refused() {
        use std::os::unix::fs::PermissionsExt;
        use std::sync::{Arc, Mutex};
        use super::super::stream::{self, Event, Sink};
        let dir = tempfile::tempdir().unwrap();
        let binary = dir.path().join("agy");
        let count = dir.path().join("count");
        std::fs::write(&binary, format!(r##"#!/bin/sh
printf 'x\n' >> '{}'
case " $* " in
  *" stream-json "*) printf '%s\n' 'invalid output format stream-json' >&2; exit 2 ;;
esac
printf '%s\n' '{{"status":"SUCCESS","response":"answer"}}'
"##, count.display())).unwrap();
        std::fs::set_permissions(&binary, std::fs::Permissions::from_mode(0o755)).unwrap();
        let events = Arc::new(Mutex::new(Vec::new()));
        let saved = Arc::clone(&events);
        let sink: Sink = Arc::new(move |event| saved.lock().unwrap().push(event));
        let answer = stream::within(sink, run_test_executable("antigravity", &binary, "hello", Level::Auto, None)).await.unwrap();
        assert_eq!(answer.0, "answer");
        assert_eq!(std::fs::read_to_string(count).unwrap().lines().count(), 2);
        assert!(events.lock().unwrap().iter().any(|event| matches!(event, Event::Reset)));
    }

    #[test]
    fn stream_cap_counts_the_result_line_not_the_whole_trace() {
        let runtime = tokio::runtime::Builder::new_current_thread().build().unwrap();
        runtime.block_on(async {
            let trace = r#"{"type":"assistant","message":{"content":[{"type":"text","text":"thinking"}]}}"#;
            let result = r#"{"type":"result","is_error":false,"result":"Done."}"#;
            // Far more trace than the cap, but each line and the result fit.
            let long: String = (0..200).map(|_| format!("{trace}\n")).collect::<String>() + result;
            assert!(long.len() > 4000);
            assert_eq!(capped(long.as_bytes(), 200, true).await.unwrap(), result.as_bytes());
            // The same bytes as plain output are over the whole-output cap.
            assert!(capped(long.as_bytes(), 200, false).await.is_err());
            // An oversized result still fails, and so does one oversized trace line.
            let big = format!(r#"{{"type":"result","result":"{}"}}"#, "x".repeat(400));
            assert!(capped(format!("{trace}\n{big}\n").as_bytes(), 200, true).await.is_err());
            assert!(capped(format!("{big}\n{result}\n").as_bytes(), 200, true).await.is_err());
        });
    }

    /// Runs `script` under `sh` as the agent, with the given limits, and returns what the run gave back.
    #[cfg(unix)]
    fn run_script(script: &str, limits: &Limits) -> Result<String, String> {
        let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        let directory = tempfile::tempdir().unwrap();
        let arguments = vec!["-c".to_owned(), script.to_owned()];
        runtime.block_on(spawn_and_collect(
            Path::new("/bin/sh"),
            &arguments,
            directory.path(),
            None,
            &[],
            limits,
            "Test agent",
            true,
            None,
        ))
    }

    #[cfg(unix)]
    const TURN: &str = r#"echo '{"type":"assistant","message":{"id":"m'$i'","content":[]}}'"#;

    #[test]
    #[cfg(unix)]
    fn a_run_past_the_turn_limit_is_stopped_with_the_reason() {
        let limits = Limits { max_turns: 2, ..levels::limits(false) };
        // Sleeps after the turns: only a stop on the limit finishes this quickly.
        let script = format!("for i in 1 2 3; do {TURN}; done; sleep 30");
        let started = std::time::Instant::now();
        let error = run_script(&script, &limits).unwrap_err();
        assert!(error.contains("2 turns"), "{error}");
        assert!(started.elapsed() < std::time::Duration::from_secs(10));
        // Within the limit, the same shape of run completes.
        let result = r#"echo '{"type":"result","result":"ok"}'"#;
        assert!(run_script(&format!("for i in 1 2; do {TURN}; done; {result}"), &limits).is_ok());
    }

    #[test]
    #[cfg(unix)]
    fn a_run_past_the_time_limit_is_stopped_with_the_reason() {
        let limits = Limits { time: std::time::Duration::from_millis(300), ..levels::limits(false) };
        let started = std::time::Instant::now();
        let error = run_script("sleep 30", &limits).unwrap_err();
        assert!(error.contains("time limit"), "{error}");
        assert!(started.elapsed() < std::time::Duration::from_secs(10));
    }

    #[test]
    #[cfg(unix)]
    fn a_tool_output_over_the_cap_stops_the_run() {
        let limits = Limits { max_tool_output_bytes: 50, ..levels::limits(false) };
        let big = "x".repeat(80);
        let script = format!(
            r#"echo '{{"type":"user","message":{{"content":[{{"type":"tool_result","tool_use_id":"t","content":"{big}"}}]}}}}'; sleep 30"#
        );
        let error = run_script(&script, &limits).unwrap_err();
        assert!(error.contains("50 bytes"), "{error}");
    }

    #[test]
    fn the_level_reaches_the_claude_command_line() {
        for (level, expected) in [(Level::Low, Some("low")), (Level::Auto, None), (Level::High, Some("high"))] {
            let arguments = levels::args("claude", level);
            assert_eq!(arguments.get(1).map(String::as_str), expected);
            assert_eq!(arguments.first().map(String::as_str), expected.map(|_| "--effort"));
        }
    }

    #[test]
    fn opencode_code_mode_keeps_nested_tools_denied() {
        let base = json!({"permission": {"*": "deny"}});
        for model in [None, Some("opencode/deepseek-v4.1-flash-free")] {
            let mut config = base.clone();
            opencode_plain_config(&mut config, Some((2, 6, 7)), model);
            assert_eq!(config["permission"], json!({"*":"deny","execute":"allow"}));
            assert_eq!(config["permissions"], json!([
                {"action":"*","resource":"*","effect":"deny"},
                {"action":"execute","resource":"*","effect":"allow"}
            ]));
        }
        for (version, model) in [
            (None, None), (Some((1, 2, 3)), None),
            (Some((2, 7, 0)), Some("other/test-free")),
            (Some((2, 7, 0)), Some("opencode/gpt-5.4")),
        ] {
            let mut config = base.clone();
            opencode_plain_config(&mut config, version, model);
            assert_eq!(config, base);
        }
    }

    #[test]
    fn distinguishes_unavailable_opencode_models_from_limits() {
        let missing = r#"{"type":"error","error":{"type":"provider.no-route"}}"#;
        let limited = r#"{"type":"error","error":{"status":429,"retryAfterMs":61000}}"#;
        assert!(failure_message("OpenCode", missing).contains("Refresh the model list"));
        assert!(failure_message("OpenCode", limited).contains("2 min"));
    }

    #[test]
    fn parses_agent_versions_and_outputs() {
        assert_eq!(parse_semver("2.1.336 (Claude Code)"), Some((2, 1, 336)));
        assert_eq!(parse_semver("codex-cli 0.174.0"), Some((0, 174, 0)));
        assert_eq!(parse_semver("1.5.24"), Some((1, 5, 24)));

        let agy = r#"{"conversation_id":"abc","status":"SUCCESS","response":"[0, 1]\n"}"#;
        assert_eq!(parse_agy_output(agy).unwrap(), "[0, 1]");
        let agy_stream = "{\"type\":\"step_update\",\"step_type\":\"agent_response\",\"text_delta\":\"preview\"}\n{\"type\":\"result\",\"result\":{\"status\":\"SUCCESS\",\"response\":\"final\"}}";
        assert_eq!(parse_agy_output(agy_stream).unwrap(), "final");
        assert!(parse_agy_output(r#"{"type":"result","result":{"status":"FAILED","response":"not an answer"}}"#).is_err());

        let oc = concat!(
            r#"{"type":"step_start","part":{"type":"step-start"}}"#,
            "\n",
            r#"{"type":"text","part":{"type":"text","text":"[5, "}}"#,
            "\n",
            r#"{"type":"text","part":{"type":"text","text":"7]"}}"#,
            "\n"
        );
        assert_eq!(parse_opencode_output(oc).unwrap(), "[5, 7]");
        let cumulative = "{\"type\":\"text\",\"part\":{\"id\":\"x\",\"text\":\"Hel\"}}\n{\"type\":\"text\",\"part\":{\"id\":\"x\",\"text\":\"Hello\"}}";
        assert_eq!(parse_opencode_output(cumulative).unwrap(), "Hello");
    }

    #[test]
    fn extracts_json_arrays_from_markdown_fences() {
        assert_eq!(extract_json_payload("```json\n[1, 2, 3]\n```"), "[1, 2, 3]");
        assert_eq!(extract_json_payload("Answer:\n[0, 2]"), "[0, 2]");
        assert_eq!(extract_json_payload("[5, 7]"), "[5, 7]");
    }
}

#[cfg(test)]
pub(super) async fn run_test_executable(
    agent: &str, executable: &Path, prompt: &str, level: Level, model: Option<&str>,
) -> Result<(String, Vec<Value>), String> {
    match agent {
        "claude" => run_claude(executable, Some((2, 1, 112)), prompt, None, &[], level, model, None).await,
        "codex" => run_codex(executable, prompt, None, &[], level, model).await,
        "antigravity" => run_agy(executable, prompt, None, &[], level, model).await,
        "opencode" => run_opencode(executable, Some((2, 6, 7)), prompt, None, &[], level, model).await,
        _ => Err("Unsupported test agent".into()),
    }
}

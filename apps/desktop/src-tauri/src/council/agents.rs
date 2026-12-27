use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{LazyLock, Mutex};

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

static PROBE_CACHE: LazyLock<Mutex<Option<HashMap<&'static str, Probe>>>> =
    LazyLock::new(|| Mutex::new(None));

pub fn invalidate_cache() {
    if let Ok(mut guard) = PROBE_CACHE.lock() {
        *guard = None;
    }
}

#[cfg(test)]
tokio::task_local! {
    static TEST_PROBES: HashMap<&'static str, Probe>;
}

#[cfg(test)]
pub(super) async fn with_test_probes<T>(
    binaries: &[(&'static str, PathBuf)], work: impl Future<Output = T>,
) -> T {
    let probes = binaries.iter().map(|(id, path)| (*id, Probe {
        primary: Some((path.clone(), Some((2, 1, 112)), "test".into())),
        fallback: None,
    })).collect();
    TEST_PROBES.scope(probes, work).await
}

fn probes() -> HashMap<&'static str, Probe> {
    #[cfg(test)]
    if let Ok(probes) = TEST_PROBES.try_with(Clone::clone) {
        return probes;
    }
    if let Ok(guard) = PROBE_CACHE.lock()
        && let Some(cached) = guard.as_ref()
    {
        return cached.clone();
    }
    let mut map = HashMap::new();
    for id in ["claude", "codex", "opencode", "antigravity", "gemini"] {
        map.insert(id, probe_agent(id));
    }
    if let Ok(mut guard) = PROBE_CACHE.lock() {
        *guard = Some(map.clone());
    }
    map
}

fn probe_agent(agent: &str) -> Probe {
    match agent {
        "claude" => {
            let primary_bin = valid_executable(contracts::exe::find_program("claude"));
            let legacy_bin = valid_executable(contracts::exe::find_program("claude-legacy"))
                .filter(|legacy| primary_bin.as_ref() != Some(legacy));
            let primary = primary_bin.and_then(|bin| probe_version(&bin));
            let fallback = legacy_bin.and_then(|bin| probe_version(&bin));
            match (primary, fallback) {
                (Some(p), fb) => Probe {
                    primary: Some(p),
                    fallback: fb,
                },
                (None, Some(fb)) => Probe {
                    primary: Some(fb),
                    fallback: None,
                },
                (None, None) => Probe {
                    primary: None,
                    fallback: None,
                },
            }
        }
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
    let output = command.output().ok()?;
    if !output.status.success() {
        return None;
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);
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

pub fn enabled(agent: &str) -> bool {
    if agent == "local" {
        return true;
    }
    if !is_lead_capable(agent) {
        return false;
    }
    probes()
        .get(agent)
        .is_some_and(|probe| probe.primary.is_some())
}

pub fn default_roles() -> (String, Option<String>) {
    let map = probes();
    super::roles::defaults(|id| map.get(id).is_some_and(|p| p.primary.is_some()))
}

pub fn view_entries() -> Vec<Value> {
    let map = probes();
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
            let probe = map.get(id);
            let installed = probe.is_some_and(|p| p.primary.is_some())
                || contracts::exe::find_program(if id == "antigravity" { "agy" } else { id }).is_some();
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
                    "CLI not found on PATH. External ACP-compatible clients can still connect.".into(),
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
    let map = probes();
    let probe = map
        .get(agent)
        .filter(|_| is_lead_capable(agent))
        .ok_or_else(|| "This tutor is not available for unattended study requests.".to_owned())?;
    let primary = probe
        .primary
        .as_ref()
        .ok_or_else(|| format!("{} is not installed or could not start.", label_of(agent)))?;

    match agent {
        "claude" => {
            match run_claude(&primary.0, primary.1, prompt, tool, images, level, model).await {
                Ok(output) => Ok(output),
                Err(primary_err) => {
                    if let Some(fallback) = probe.fallback.as_ref() {
                        run_claude(&fallback.0, fallback.1, prompt, tool, images, level, model)
                            .await
                            .map_err(|fallback_err| {
                                format!(
                                    "{primary_err} Fallback Claude CLI also failed: {fallback_err}"
                                )
                            })
                    } else if primary.1.is_none_or(|v| v >= (2, 1, 259)) {
                        // Retry once without `--permission-prompts` in case the installed binary is an older shim.
                        run_claude(&primary.0, Some((2, 1, 112)), prompt, tool, images, level, model)
                            .await
                            .map_err(|_| primary_err)
                    } else {
                        Err(primary_err)
                    }
                }
            }
        }
        "codex" => run_codex(&primary.0, prompt, tool, images, level, model).await,
        "antigravity" => run_agy(&primary.0, prompt, tool, images, level, model).await,
        "opencode" => run_opencode(&primary.0, prompt, tool, images, level, model).await,
        _ => Err("This tutor is not available for unattended study requests.".into()),
    }
}

/// The arguments that start this binary's tool server for a run: the chat's study tools when `tool` names a study
/// context (`study:<path>`), otherwise the authoring server for that one tool. Both write receipts to `receipts`.
fn tool_server_args(tool: Option<&str>, receipts: &Path) -> Vec<String> {
    let receipts = receipts.to_string_lossy().into_owned();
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
) -> Result<(String, Vec<Value>), String> {
    let authoring = tool.is_some();
    let directory = tempfile::tempdir().map_err(io_err)?;
    let receipts = directory.path().join("tutorio-authoring-receipts.jsonl");
    let staged = if images.is_empty() {
        None
    } else {
        Some(attachments::stage_for_agent(directory.path(), images)?)
    };
    let mut arguments = claude::build_solver_args(model);
    if version.is_some_and(|v| v < (2, 1, 259))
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
    }
    let session = run_events::current();
    let events_file = directory.path().join("tutorio-run-events.jsonl");
    let mut extra_env: Vec<(&str, std::ffi::OsString)> = Vec::new();
    if authoring || staged.is_some() {
        let current = std::env::current_exe().map_err(io_err)?;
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
        &levels::limits(authoring),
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
    let receipts = directory.path().join("tutorio-authoring-receipts.jsonl");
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

    if let Some((_, ref staged_paths, _)) = staged {
        for image_path in staged_paths {
            arguments.push("-i".into());
            arguments.push(image_path.to_string_lossy().into_owned());
        }
    }

    let mut extra_env: Vec<(&str, std::ffi::OsString)> = Vec::new();
    if authoring || staged.is_some() {
        let current = std::env::current_exe().map_err(io_err)?;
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
        &levels::limits(authoring),
        "Codex",
        false,
        None,
    )
    .await?;

    let reply = std::fs::read_to_string(&last_message)
        .ok()
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| stdout.trim().to_owned());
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
    let receipts = workdir.join("tutorio-authoring-receipts.jsonl");
    let staged = if images.is_empty() {
        None
    } else {
        Some(attachments::stage_for_agent(&workdir, images)?)
    };

    let mut allowed: Vec<String> = Vec::new();
    let mut extra_env: Vec<(&str, std::ffi::OsString)> = Vec::new();
    if authoring {
        std::fs::File::create(&receipts).map_err(io_err)?;
        let current = std::env::current_exe().map_err(io_err)?;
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

    let timeout_flag = if authoring { "870s" } else { "110s" };
    let mut arguments: Vec<String> = vec![
        "--mode".into(),
        "accept-edits".into(),
        "--sandbox".into(),
        "--output-format".into(),
        "json".into(),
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

    let raw = spawn_and_collect(
        executable,
        &arguments,
        &workdir,
        None,
        &extra_env,
        &levels::limits(authoring),
        "Antigravity",
        false,
        None,
    )
    .await?;

    let reply = parse_agy_output(&raw)?;
    let artifacts = if authoring {
        crate::authoring::receipts(&receipts)?
    } else {
        Vec::new()
    };
    Ok((reply, artifacts))
}

async fn run_opencode(
    executable: &Path,
    prompt: &str,
    tool: Option<&str>,
    images: &[ResolvedImage],
    level: Level,
    model: Option<&str>,
) -> Result<(String, Vec<Value>), String> {
    let authoring = tool.is_some();
    let directory = tempfile::tempdir().map_err(io_err)?;
    let receipts = directory.path().join("tutorio-authoring-receipts.jsonl");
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
        let current = std::env::current_exe().map_err(io_err)?;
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
        let current = std::env::current_exe().map_err(io_err)?;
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

    let config = json!({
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
        &levels::limits(authoring),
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
    // The last complete line that is a `result` message replaces any earlier one.
    let keep_if_result = |line: &mut Vec<u8>, result: &mut Vec<u8>, watch: Option<&mut LimitWatch>| {
        if let Ok(text) = std::str::from_utf8(line) {
            if let Some(watcher) = watch {
                watcher.line(text);
            }
            if run_events::claude_result_line(text).is_some() {
                *result = std::mem::take(line);
            }
        }
        line.clear();
    };
    loop {
        let read = stream.read(&mut chunk).await?;
        if read == 0 {
            break;
        }
        if let Some(watcher) = observer.as_deref_mut() {
            watcher.feed(&chunk[..read]);
        }
        if !stream_json {
            raw.extend_from_slice(&chunk[..read]);
            if raw.len() as u64 > max_bytes {
                return Err(too_long());
            }
            continue;
        }
        for piece in chunk[..read].split_inclusive(|&byte| byte == b'\n') {
            line.extend_from_slice(piece);
            if line.len() as u64 > max_bytes + 1 {
                return Err(line_too_long());
            }
            if piece.ends_with(b"\n") {
                keep_if_result(&mut line, &mut result, watch.as_deref_mut());
                // A limit stops the run now; the caller reads which one from the watch.
                if watch.as_deref().is_some_and(|watcher| watcher.hit.is_some()) {
                    return Err(std::io::Error::other("run limit reached"));
                }
            }
        }
    }
    if stream_json {
        keep_if_result(&mut line, &mut result, watch);
        return Ok(result);
    }
    Ok(raw)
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
        .stderr(Stdio::null())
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

    let mut child = command
        .spawn()
        .map_err(|_| format!("Tutorio could not start {display_name}."))?;
    let maybe_input = child.stdin.take();
    let stream = child
        .stdout
        .take()
        .ok_or_else(|| format!("{display_name} output is unavailable."))?;

    // Turns and tool output are read from the stream, so only a stream-json session can be watched for them.
    let mut watch = stream_json.then(|| LimitWatch::new(limits));
    let result = tokio::time::timeout(limits.time, async {
        if let (Some(mut input), Some(text)) = (maybe_input, stdin_prompt) {
            input.write_all(text.as_bytes()).await?;
            drop(input);
        }
        let raw = read_capped(stream, limits.max_response_bytes, stream_json, observer.as_deref_mut(), watch.as_mut()).await?;
        Ok::<_, std::io::Error>((child.wait().await?, raw))
    })
    .await;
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
        return Err(failure_message(display_name, &String::from_utf8_lossy(&result.1)));
    }
    String::from_utf8(result.1).map_err(|_| format!("{display_name} returned an invalid response."))
}

/// Explains a failed run. A used-up allowance is named as such, because checking the sign-in would not help.
fn failure_message(display_name: &str, raw: &str) -> String {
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
        .or_else(|_| {
            trimmed
                .lines()
                .rev()
                .find_map(|line| serde_json::from_str::<Value>(line.trim()).ok())
                .ok_or(())
        })
        .map_err(|_| "Antigravity returned output that was not valid JSON.".to_owned())?;
    if parsed
        .get("status")
        .and_then(Value::as_str)
        .is_some_and(|status| !status.eq_ignore_ascii_case("SUCCESS"))
        || parsed.get("is_error").and_then(Value::as_bool) == Some(true)
    {
        return Err("Antigravity reported a failed turn.".into());
    }
    parsed
        .get("response")
        .or_else(|| parsed.get("result"))
        .and_then(Value::as_str)
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "Antigravity did not return a usable answer.".into())
}

pub fn parse_opencode_output(raw: &str) -> Result<String, String> {
    let mut collected = String::new();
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
                collected.push_str(chunk);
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
    use super::*;

    async fn capped(input: &[u8], max: u64, stream: bool) -> Result<Vec<u8>, std::io::Error> {
        read_capped(input, max, stream, None, None).await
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
    fn parses_agent_versions_and_outputs() {
        assert_eq!(parse_semver("2.1.336 (Claude Code)"), Some((2, 1, 336)));
        assert_eq!(parse_semver("codex-cli 0.174.0"), Some((0, 174, 0)));
        assert_eq!(parse_semver("1.5.24"), Some((1, 5, 24)));

        let agy = r#"{"conversation_id":"abc","status":"SUCCESS","response":"[0, 1]\n"}"#;
        assert_eq!(parse_agy_output(agy).unwrap(), "[0, 1]");

        let oc = concat!(
            r#"{"type":"step_start","part":{"type":"step-start"}}"#,
            "\n",
            r#"{"type":"text","part":{"type":"text","text":"[5, "}}"#,
            "\n",
            r#"{"type":"text","part":{"type":"text","text":"7]"}}"#,
            "\n"
        );
        assert_eq!(parse_opencode_output(oc).unwrap(), "[5, 7]");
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
        "claude" => run_claude(executable, Some((2, 1, 112)), prompt, None, &[], level, model).await,
        "codex" => run_codex(executable, prompt, None, &[], level, model).await,
        "antigravity" => run_agy(executable, prompt, None, &[], level, model).await,
        "opencode" => run_opencode(executable, prompt, None, &[], level, model).await,
        _ => Err("Unsupported test agent".into()),
    }
}

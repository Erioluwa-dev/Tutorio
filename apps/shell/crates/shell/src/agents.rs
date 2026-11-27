//! Which agent CLIs exist on this machine, the remembered choice, and driver/solver construction.

use std::path::PathBuf;
use std::sync::Arc;

use anyhow::{Result, anyhow};
use contracts::{AgentDriver, AgentKind, Solver};
use serde::{Deserialize, Serialize};

use crate::backend::Backend;

pub const ALL: [AgentKind; 5] = [
    AgentKind::Claude,
    AgentKind::Codex,
    AgentKind::OpenCode,
    AgentKind::Gemini,
    AgentKind::Demo,
];

pub fn label(k: AgentKind) -> &'static str {
    match k {
        AgentKind::Claude => "Claude",
        AgentKind::Codex => "Codex",
        AgentKind::OpenCode => "OpenCode",
        AgentKind::Gemini => "Gemini",
        AgentKind::Demo => "Demo",
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AgentChoice {
    pub kind: AgentKind,
    pub available: bool,
    /// One line under the name: where it was found, or what is missing.
    pub detail: String,
}

fn found(name: &str) -> Option<PathBuf> {
    acp::which(name)
}

/// Probe PATH for each agent CLI. Nothing is executed.
pub fn detect() -> Vec<AgentChoice> {
    ALL.iter()
        .map(|&kind| {
            let (available, detail) = match kind {
                AgentKind::Claude => {
                    let bin = claude::config::load()
                        .ok()
                        .and_then(|c| c.claude_bin)
                        .unwrap_or_else(|| "claude".into());
                    match found(&bin) {
                        Some(p) => (
                            true,
                            format!("signed in with your own login ({})", p.display()),
                        ),
                        None => (false, "`claude` not found on PATH".to_string()),
                    }
                }
                AgentKind::Codex => match (found("codex-acp"), found("npx")) {
                    (Some(p), _) => (true, format!("via codex-acp ({})", p.display())),
                    (None, Some(_)) => (
                        true,
                        "via npx @zed-industries/codex-acp (downloads on first use)".to_string(),
                    ),
                    (None, None) => (false, "needs `codex-acp` or `npx` on PATH".to_string()),
                },
                AgentKind::OpenCode => match found("opencode") {
                    Some(p) => (true, format!("opencode acp ({})", p.display())),
                    None => (false, "`opencode` not found on PATH".to_string()),
                },
                AgentKind::Gemini => match found("gemini") {
                    Some(p) => (true, format!("gemini --experimental-acp ({})", p.display())),
                    None => (false, "`gemini` not found on PATH".to_string()),
                },
                AgentKind::Demo => (true, "scripted, offline, spends nothing".to_string()),
            };
            AgentChoice {
                kind,
                available,
                detail,
            }
        })
        .collect()
}

pub fn driver_for(kind: AgentKind, backend: &dyn Backend) -> Result<Arc<dyn AgentDriver>> {
    match kind {
        AgentKind::Claude => Ok(Arc::new(claude::ClaudeDriver::new())),
        AgentKind::Codex | AgentKind::OpenCode | AgentKind::Gemini => {
            Ok(Arc::new(acp::AcpDriver::new(kind)))
        }
        AgentKind::Demo => backend
            .demo_driver()
            .ok_or_else(|| anyhow!("this backend has no demo driver")),
    }
}

/// Independent solvers for verification: every other installed agent first, then the author's
/// own kind last. The verifier prefers a different family; the author's kind (a fresh session
/// with no context) is the fallback when only one CLI is installed, so verification still runs.
pub fn solvers_for(author: AgentKind, choices: &[AgentChoice]) -> Vec<Arc<dyn Solver>> {
    let usable = |c: &&AgentChoice| c.available && c.kind != AgentKind::Demo;
    let others = choices.iter().filter(usable).filter(|c| c.kind != author);
    let same = choices.iter().filter(usable).filter(|c| c.kind == author);
    others
        .chain(same)
        .map(|c| -> Arc<dyn Solver> {
            match c.kind {
                AgentKind::Claude => Arc::new(claude::ClaudeSolver::new()),
                k => Arc::new(acp::AcpSolver::new(k)),
            }
        })
        .collect()
}

#[derive(Serialize, Deserialize)]
struct Remembered {
    agent: AgentKind,
}

fn choice_path() -> PathBuf {
    claude::config::config_dir().join("shell.json")
}

pub fn load_choice() -> Option<AgentKind> {
    let text = std::fs::read_to_string(choice_path()).ok()?;
    serde_json::from_str::<Remembered>(&text)
        .ok()
        .map(|r| r.agent)
}

pub fn save_choice(kind: AgentKind) -> Result<()> {
    let p = choice_path();
    if let Some(dir) = p.parent() {
        std::fs::create_dir_all(dir)?;
    }
    std::fs::write(&p, serde_json::to_string(&Remembered { agent: kind })?)?;
    Ok(())
}

/// Where the shell keeps courses, workspaces and per-session agent directories.
pub fn data_dir() -> PathBuf {
    if let Some(x) = std::env::var_os("XDG_DATA_HOME").filter(|v| !v.is_empty()) {
        return PathBuf::from(x).join("tutorio-shell");
    }
    #[cfg(windows)]
    if let Some(x) = std::env::var_os("LOCALAPPDATA").filter(|v| !v.is_empty()) {
        return PathBuf::from(x).join("tutorio-shell");
    }
    let home = std::env::var_os("HOME")
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir);
    home.join(".local").join("share").join("tutorio-shell")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn demo_is_always_available_and_listed_last() {
        let c = detect();
        assert_eq!(c.len(), 5);
        assert!(
            c.last()
                .is_some_and(|d| d.kind == AgentKind::Demo && d.available)
        );
    }

    #[test]
    fn solvers_put_other_families_first_and_exclude_demo() {
        let choices: Vec<AgentChoice> = ALL
            .iter()
            .map(|&kind| AgentChoice {
                kind,
                available: true,
                detail: String::new(),
            })
            .collect();
        let kinds: Vec<AgentKind> = solvers_for(AgentKind::Claude, &choices)
            .iter()
            .map(|s| s.kind())
            .collect();
        assert_eq!(
            kinds,
            vec![
                AgentKind::Codex,
                AgentKind::OpenCode,
                AgentKind::Gemini,
                AgentKind::Claude
            ]
        );
    }
}

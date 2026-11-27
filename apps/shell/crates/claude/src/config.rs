//! Sign-in configuration for the Claude Code CLI: `$XDG_CONFIG_HOME/tutorio-shell/agent.json`.
//!
//! ```json
//! {"auth":"login"}
//! {"auth":"api_key","api_key":"env:MY_KEY_VAR","model":"sonnet","claude_bin":"/opt/bin/claude"}
//! ```
//!
//! The default is the learner's own `claude` login. A key is never stored in the file: the
//! value must be `env:NAME`, so a leaked config cannot leak a key.

use std::path::{Path, PathBuf};

use contracts::ContractError;
use serde::Deserialize;

/// Directory for the shell's own files (this config, the remembered agent choice).
pub fn config_dir() -> PathBuf {
    if let Some(x) = std::env::var_os("XDG_CONFIG_HOME").filter(|v| !v.is_empty()) {
        return PathBuf::from(x).join("tutorio-shell");
    }
    #[cfg(windows)]
    if let Some(x) = std::env::var_os("APPDATA").filter(|v| !v.is_empty()) {
        return PathBuf::from(x).join("tutorio-shell");
    }
    let home = std::env::var_os("HOME")
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir);
    home.join(".config").join("tutorio-shell")
}

pub fn config_path() -> PathBuf {
    config_dir().join("agent.json")
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Auth {
    /// Use whatever `claude` is signed in with. API-key variables are removed from the child env.
    Login,
    /// Pass the key held in this environment variable as `ANTHROPIC_API_KEY`.
    ApiKey { env_name: String },
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AgentConfig {
    pub auth: Auth,
    pub model: Option<String>,
    pub claude_bin: Option<String>,
}

impl Default for AgentConfig {
    fn default() -> Self {
        Self {
            auth: Auth::Login,
            model: None,
            claude_bin: None,
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Raw {
    auth: Option<String>,
    api_key: Option<String>,
    model: Option<String>,
    claude_bin: Option<String>,
}

pub fn parse(json: &str) -> Result<AgentConfig, ContractError> {
    let raw: Raw = serde_json::from_str(json)
        .map_err(|e| ContractError::Invalid(format!("agent.json: {e}")))?;
    let auth = match raw.auth.as_deref().unwrap_or("login") {
        "login" => Auth::Login,
        "api_key" => {
            let v = raw.api_key.ok_or_else(|| {
                ContractError::Invalid(
                    "agent.json: auth api_key needs \"api_key\": \"env:NAME\"".into(),
                )
            })?;
            let name = v
                .strip_prefix("env:")
                .filter(|n| !n.is_empty())
                .ok_or_else(|| ContractError::Invalid("agent.json: api_key must look like \"env:NAME\"; keys are never stored in the file".into()))?;
            Auth::ApiKey {
                env_name: name.to_string(),
            }
        }
        other => {
            return Err(ContractError::Invalid(format!(
                "agent.json: unknown auth \"{other}\" (use \"login\" or \"api_key\")"
            )));
        }
    };
    Ok(AgentConfig {
        auth,
        model: raw.model.filter(|s| !s.is_empty()),
        claude_bin: raw.claude_bin.filter(|s| !s.is_empty()),
    })
}

/// Load the config; a missing file means the default (own login).
pub fn load_from(path: &Path) -> Result<AgentConfig, ContractError> {
    let text = match std::fs::read_to_string(path) {
        Ok(t) => t,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(AgentConfig::default()),
        Err(e) => {
            return Err(ContractError::Io(format!(
                "could not read {}: {e}",
                path.display()
            )));
        }
    };
    check_private(path)?;
    parse(&text)
}

pub fn load() -> Result<AgentConfig, ContractError> {
    load_from(&config_path())
}

/// The file names a key variable, so it must not be readable by other users.
#[cfg(unix)]
fn check_private(path: &Path) -> Result<(), ContractError> {
    use std::os::unix::fs::PermissionsExt;
    let mode = std::fs::metadata(path)
        .map_err(|e| ContractError::Io(format!("{}: {e}", path.display())))?
        .permissions()
        .mode();
    if mode & 0o077 != 0 {
        return Err(ContractError::Invalid(format!(
            "{} is readable by other users; run `chmod 600 {}`",
            path.display(),
            path.display()
        )));
    }
    Ok(())
}

/// Windows has no mode bits to check. The files live under the user's profile (`%APPDATA%`,
/// `%LOCALAPPDATA%`), whose inherited ACL already denies other non-admin users.
#[cfg(windows)]
fn check_private(path: &Path) -> Result<(), ContractError> {
    std::fs::metadata(path)
        .map(|_| ())
        .map_err(|e| ContractError::Io(format!("{}: {e}", path.display())))
}

/// Write the config with mode 0600 (on Windows, the profile directory's ACL does that job).
pub fn write_to(path: &Path, json: &str) -> Result<(), ContractError> {
    use std::io::Write;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)
            .map_err(|e| ContractError::Io(format!("{}: {e}", dir.display())))?;
    }
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let mut f = opts
        .open(path)
        .map_err(|e| ContractError::Io(format!("{}: {e}", path.display())))?;
    f.write_all(json.as_bytes())
        .map_err(|e| ContractError::Io(format!("{}: {e}", path.display())))
}

/// Environment changes for the child process.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct EnvOps {
    pub set: Vec<(String, String)>,
    pub remove: Vec<String>,
}

const KEY_VARS: [&str; 2] = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"];

/// Work out the child environment. `lookup` reads the parent environment (injected for tests).
/// Extra values written `env:NAME` are read through `lookup` too. Removals are applied after
/// sets, so a caller cannot smuggle a key past the login policy.
pub fn env_ops(
    cfg: &AgentConfig,
    extra: &[(String, String)],
    lookup: &dyn Fn(&str) -> Option<String>,
) -> Result<EnvOps, ContractError> {
    let mut ops = EnvOps::default();
    for (k, v) in extra {
        let val = match v.strip_prefix("env:") {
            Some(n) => lookup(n).ok_or_else(|| {
                ContractError::Invalid(format!("environment variable {n} is not set"))
            })?,
            None => v.clone(),
        };
        ops.set.push((k.clone(), val));
    }
    match &cfg.auth {
        Auth::Login => ops.remove.extend(KEY_VARS.iter().map(|s| (*s).to_string())),
        Auth::ApiKey { env_name } => {
            let key = lookup(env_name).filter(|k| !k.is_empty()).ok_or_else(|| {
                ContractError::Invalid(format!(
                    "agent.json asks for the key in ${env_name}, but that variable is not set"
                ))
            })?;
            ops.set.retain(|(k, _)| !KEY_VARS.contains(&k.as_str()));
            ops.set.push(("ANTHROPIC_API_KEY".into(), key));
            ops.remove.push("ANTHROPIC_AUTH_TOKEN".into());
        }
    }
    Ok(ops)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn lookup(n: &str) -> Option<String> {
        (n == "MYKEY").then(|| "sk-secret".to_string())
    }

    #[test]
    fn default_is_login_and_strips_key_vars() {
        let cfg = parse("{}").unwrap_or_default();
        assert_eq!(cfg.auth, Auth::Login);
        let ops =
            env_ops(&cfg, &[("ANTHROPIC_API_KEY".into(), "x".into())], &lookup).unwrap_or_default();
        assert!(ops.remove.contains(&"ANTHROPIC_API_KEY".to_string()));
        assert!(ops.remove.contains(&"ANTHROPIC_AUTH_TOKEN".to_string()));
    }

    #[test]
    fn api_key_comes_from_the_named_variable() {
        let cfg = parse(r#"{"auth":"api_key","api_key":"env:MYKEY","model":"sonnet"}"#)
            .unwrap_or_default();
        assert_eq!(cfg.model.as_deref(), Some("sonnet"));
        let ops = env_ops(&cfg, &[], &lookup).unwrap_or_default();
        assert_eq!(
            ops.set,
            vec![("ANTHROPIC_API_KEY".to_string(), "sk-secret".to_string())]
        );
        assert_eq!(ops.remove, vec!["ANTHROPIC_AUTH_TOKEN".to_string()]);
    }

    #[test]
    fn rejects_literal_keys_and_unset_variables() {
        assert!(parse(r#"{"auth":"api_key","api_key":"sk-literal"}"#).is_err());
        assert!(parse(r#"{"auth":"api_key"}"#).is_err());
        assert!(parse(r#"{"auth":"magic"}"#).is_err());
        let cfg = parse(r#"{"auth":"api_key","api_key":"env:NOPE"}"#).unwrap_or_default();
        assert!(env_ops(&cfg, &[], &lookup).is_err());
    }

    #[cfg(windows)]
    #[test]
    fn written_file_round_trips() {
        let dir = std::env::temp_dir().join(format!("tutorio-cfg-{}", uuid::Uuid::new_v4()));
        let p = dir.join("agent.json");
        assert!(write_to(&p, r#"{"auth":"login"}"#).is_ok());
        assert!(load_from(&p).is_ok());
        assert!(load_from(&dir.join("missing.json")).is_ok());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn written_file_is_private_and_loose_files_are_refused() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("tutorio-cfg-{}", uuid::Uuid::new_v4()));
        let p = dir.join("agent.json");
        assert!(write_to(&p, r#"{"auth":"login"}"#).is_ok());
        let mode = std::fs::metadata(&p)
            .map(|m| m.permissions().mode() & 0o777)
            .unwrap_or(0);
        assert_eq!(mode, 0o600);
        assert!(load_from(&p).is_ok());
        assert!(std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o644)).is_ok());
        assert!(load_from(&p).is_err());
        assert!(load_from(&dir.join("missing.json")).is_ok());
        let _ = std::fs::remove_dir_all(&dir);
    }
}

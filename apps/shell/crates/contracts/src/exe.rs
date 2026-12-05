//! Finding programs on PATH the way the platform's shell does, so every crate agrees on what
//! "installed" means. On Windows that includes PATHEXT: npm installs CLIs as `.cmd` shims, and
//! `Command::new("codex")` alone only ever tries `codex.exe`.

use std::ffi::OsString;
use std::path::{Path, PathBuf};

/// Search directories for CLI tools, augmenting `PATH` on Unix/macOS so GUI apps launched from
/// Finder or Dock (where `PATH` is only `/usr/bin:/bin:/usr/sbin:/sbin`) still discover user-installed
/// agent CLIs and runtimes in `~/.local/bin`, Homebrew, MacPorts, etc.
pub fn search_paths() -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = std::env::var_os("PATH")
        .map(|raw| std::env::split_paths(&raw).collect())
        .unwrap_or_default();

    #[cfg(unix)]
    {
        let mut push_unique = |candidate: PathBuf| {
            if !candidate.as_os_str().is_empty() && !dirs.iter().any(|existing| existing == &candidate) {
                dirs.push(candidate);
            }
        };
        if let Some(home) = std::env::var_os("HOME").map(PathBuf::from) {
            for rel in [
                ".local/bin",
                ".opencode/bin",
                ".gemini/antigravity-cli/bin",
                ".cargo/bin",
                ".volta/bin",
                ".bun/bin",
            ] {
                push_unique(home.join(rel));
            }
            if let Ok(entries) = std::fs::read_dir(home.join(".local/share")) {
                let mut node_bins: Vec<PathBuf> = entries
                    .flatten()
                    .filter(|entry| {
                        entry
                            .file_name()
                            .to_string_lossy()
                            .starts_with("node-")
                    })
                    .map(|entry| entry.path().join("bin"))
                    .filter(|bin| bin.is_dir())
                    .collect();
                node_bins.sort();
                node_bins.reverse();
                for bin in node_bins {
                    push_unique(bin);
                }
            }
        }
        for sys in [
            "/opt/homebrew/bin",
            "/usr/local/bin",
            "/opt/local/bin",
            "/usr/bin",
            "/bin",
            "/usr/sbin",
            "/sbin",
        ] {
            push_unique(PathBuf::from(sys));
        }
    }

    dirs
}

/// Joined `PATH` value suitable for passing to child CLI processes so shebangs like
/// `#!/usr/bin/env node` resolve consistently when launched from a desktop bundle.
pub fn effective_path() -> OsString {
    std::env::join_paths(search_paths())
        .or_else(|_| std::env::var_os("PATH").ok_or(()))
        .unwrap_or_default()
}

/// The full path `name` resolves to, or `None` when it is not an executable file. A name that
/// already contains a path separator is checked as given instead of searched for.
pub fn find_program(name: &str) -> Option<PathBuf> {
    if name.is_empty() {
        return None;
    }
    if has_separator(name) {
        return candidates(Path::new(name))
            .into_iter()
            .find(|p| is_executable(p));
    }
    let dirs = search_paths();
    if dirs.is_empty() {
        return None;
    }
    dirs.into_iter()
        .flat_map(|dir| candidates(&dir.join(name)))
        .find(|p| is_executable(p))
}

/// Path to hand to `Command::new`: the resolved program when found, else `name` unchanged so the
/// spawn error still names what the user configured.
pub fn program_path(name: &str) -> PathBuf {
    find_program(name).unwrap_or_else(|| PathBuf::from(name))
}

fn has_separator(name: &str) -> bool {
    name.contains('/') || (cfg!(windows) && name.contains('\\'))
}

#[cfg(unix)]
fn candidates(base: &Path) -> Vec<PathBuf> {
    vec![base.to_path_buf()]
}

#[cfg(windows)]
fn candidates(base: &Path) -> Vec<PathBuf> {
    let exts = path_exts();
    let has_known_ext = base
        .extension()
        .map(|e| format!(".{}", e.to_string_lossy()).to_ascii_uppercase())
        .is_some_and(|e| exts.contains(&e));
    let mut out = Vec::new();
    if has_known_ext {
        out.push(base.to_path_buf());
    }
    for ext in &exts {
        let mut p: std::ffi::OsString = base.as_os_str().to_owned();
        p.push(ext);
        out.push(PathBuf::from(p));
    }
    out
}

#[cfg(windows)]
fn path_exts() -> Vec<String> {
    let raw: std::ffi::OsString =
        std::env::var_os("PATHEXT").unwrap_or_else(|| ".COM;.EXE;.BAT;.CMD".into());
    raw.to_string_lossy()
        .split(';')
        .map(str::trim)
        .filter(|e| e.starts_with('.') && e.len() > 1)
        .map(str::to_ascii_uppercase)
        .collect()
}

#[cfg(unix)]
fn is_executable(p: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    std::fs::metadata(p).is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
}

#[cfg(windows)]
fn is_executable(p: &Path) -> bool {
    p.is_file()
}

/// The Python interpreter name on PATH: Windows installs `python.exe`, and `python3.exe` there
/// is usually the Microsoft Store stub that opens the Store instead of running anything.
pub const PYTHON: &str = if cfg!(windows) { "python" } else { "python3" };

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn empty_and_missing_names_resolve_to_nothing() {
        assert_eq!(find_program(""), None);
        assert_eq!(find_program("definitely-not-a-real-program-tutorio"), None);
    }

    #[test]
    fn unresolved_program_path_keeps_the_name() {
        assert_eq!(
            program_path("definitely-not-a-real-program-tutorio"),
            PathBuf::from("definitely-not-a-real-program-tutorio")
        );
    }

    #[cfg(unix)]
    #[test]
    fn unix_search_paths_include_local_bin_and_system_dirs() {
        let paths = search_paths();
        assert!(paths.iter().any(|p| p == Path::new("/usr/bin")));
        if let Some(home) = std::env::var_os("HOME") {
            assert!(paths.iter().any(|p| p == &PathBuf::from(&home).join(".local/bin")));
        }
        assert!(!effective_path().is_empty());
    }

    #[cfg(windows)]
    #[test]
    fn windows_finds_cmd_shims_without_the_extension() {
        let dir = std::env::temp_dir().join(format!("tutorio-exe-{}", uuid::Uuid::new_v4()));
        assert!(std::fs::create_dir_all(&dir).is_ok());
        let shim = dir.join("fakecli.cmd");
        assert!(std::fs::write(&shim, "@echo off\r\n").is_ok());
        let bare = dir.join("fakecli");
        let found = find_program(&bare.to_string_lossy());
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(
            found.map(|p| p.to_string_lossy().to_ascii_lowercase()),
            Some(shim.to_string_lossy().to_ascii_lowercase())
        );
    }
}

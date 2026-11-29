//! Finding programs on PATH the way the platform's shell does, so every crate agrees on what
//! "installed" means. On Windows that includes PATHEXT: npm installs CLIs as `.cmd` shims, and
//! `Command::new("codex")` alone only ever tries `codex.exe`.

use std::path::{Path, PathBuf};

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
    let path = std::env::var_os("PATH")?;
    std::env::split_paths(&path)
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

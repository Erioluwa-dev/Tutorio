//! Runs a task's tests through a fixed allowlist of runners, one per `Language`.
//!
//! The command line comes from the `Language` enum and nowhere else; an agent supplies file
//! contents, never a command, an argument or an environment variable. Each run gets a fresh
//! temporary directory, a cleared environment, a timeout that kills the whole process group, and
//! capped output. Under bubblewrap (when installed and usable) it also has no network and a
//! read-only view of the rest of the machine.

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use contracts::{Language, SourceFile, TestRun};
use tokio::io::AsyncReadExt;
use tokio::process::Command;

use crate::paths::check_relative_path;

/// How much of each stream is kept for counting passes and failures (the display copy in
/// `TestRun::output` is cut down further).
const PARSE_CAP: usize = 1024 * 1024;

#[derive(Clone, Debug)]
pub struct RunLimits {
    pub timeout: Duration,
    /// Cap on `TestRun::output` in bytes.
    pub output_cap: usize,
}

impl Default for RunLimits {
    fn default() -> Self {
        Self {
            timeout: Duration::from_secs(30),
            output_cap: 16 * 1024,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Sandbox {
    Bubblewrap,
    /// bwrap is not installed or not usable here: the tests ran as an ordinary child process.
    None,
}

impl Sandbox {
    pub fn describe(self) -> &'static str {
        match self {
            Sandbox::Bubblewrap => "ran under bubblewrap (no network, read-only system)",
            Sandbox::None if cfg!(windows) => {
                "ran without a sandbox (none is available on Windows); only the temp dir, timeout, cleared environment and output cap applied"
            }
            Sandbox::None => {
                "ran without a sandbox (bubblewrap unavailable); only the temp dir, timeout, cleared environment and output cap applied"
            }
        }
    }
}

#[derive(Clone, Debug)]
pub struct RunOutcome {
    pub run: TestRun,
    pub sandbox: Sandbox,
}

#[derive(Debug, thiserror::Error)]
pub enum RunError {
    #[error(
        "{language:?} toolchain missing: `{program}` was not found on PATH, so tasks in this language cannot be verified on this machine"
    )]
    ToolchainMissing {
        language: Language,
        program: &'static str,
    },
    #[error("invalid file in task: {0}")]
    InvalidFile(String),
    #[error("could not run tests: {0}")]
    Io(String),
}

/// The program each language's runner needs on PATH.
pub fn toolchain_program(language: Language) -> &'static str {
    match language {
        Language::Python => contracts::exe::PYTHON,
        Language::TypeScript | Language::JavaScript => "bun",
        Language::Rust => "cargo",
        Language::Go => "go",
    }
}

fn find_on_path(program: &str) -> Option<PathBuf> {
    contracts::exe::find_program(program)
}

pub fn toolchain_available(language: Language) -> bool {
    find_on_path(toolchain_program(language)).is_some()
}

/// bwrap is only used if a trivial sandboxed command works: some hosts ship it but forbid
/// unprivileged user namespaces, and a broken sandbox would fail every task.
#[cfg(windows)]
pub(crate) fn bwrap_usable() -> Option<PathBuf> {
    None
}

#[cfg(unix)]
pub(crate) fn bwrap_usable() -> Option<PathBuf> {
    static USABLE: std::sync::OnceLock<Option<PathBuf>> = std::sync::OnceLock::new();
    USABLE
        .get_or_init(|| {
            let bwrap = find_on_path("bwrap")?;
            let ok = std::process::Command::new(&bwrap)
                .args(["--unshare-all", "--ro-bind", "/", "/", "--", "true"])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status()
                .is_ok_and(|s| s.success());
            ok.then_some(bwrap)
        })
        .clone()
}

/// The fixed command for a language, as program-relative arguments.
fn command_for(language: Language) -> &'static [&'static str] {
    match language {
        Language::Python => &["-m", "unittest", "discover"],
        // `--no-install` stops bun fetching packages from the network for unresolved imports.
        Language::TypeScript | Language::JavaScript => &["test", "--no-install"],
        Language::Rust => &["test", "--offline"],
        // -v lists each test so passes can be counted; -count=1 bypasses the test cache.
        Language::Go => &["test", "-v", "-count=1", "./..."],
    }
}

/// Files the runner itself writes for languages whose projects need a manifest.
fn generated_files(language: Language) -> Vec<SourceFile> {
    match language {
        Language::Rust => vec![SourceFile {
            path: "Cargo.toml".into(),
            content: "[package]\nname = \"task\"\nversion = \"0.1.0\"\nedition = \"2021\"\n\n[dependencies]\n".into(),
        }],
        Language::Go => vec![SourceFile { path: "go.mod".into(), content: "module task\n\ngo 1.21\n".into() }],
        _ => vec![],
    }
}

fn write_files(dir: &Path, files: &[SourceFile]) -> Result<(), RunError> {
    for f in files {
        check_relative_path(&f.path).map_err(RunError::InvalidFile)?;
        let target = dir.join(&f.path);
        if let Some(parent) = target.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| RunError::Io(format!("create {}: {e}", parent.display())))?;
        }
        std::fs::write(&target, &f.content)
            .map_err(|e| RunError::Io(format!("write {}: {e}", target.display())))?;
    }
    Ok(())
}

/// The environment a run gets. Only PATH, HOME (the temp dir) and LANG are general; the rest is
/// per-language toolchain plumbing that points caches at the temp dir and turns off network.
fn environment(language: Language, root: &Path, home: &Path) -> Vec<(OsString, OsString)> {
    let mut env: Vec<(OsString, OsString)> = vec![
        ("PATH".into(), std::env::var_os("PATH").unwrap_or_default()),
        ("HOME".into(), home.as_os_str().to_owned()),
        ("LANG".into(), "C.UTF-8".into()),
    ];
    let mut set = |k: &str, v: OsString| env.push((k.into(), v));
    // Windows programs fail in odd ways without these (Python cannot seed `random`, rustc cannot
    // find Visual Studio and falls back to whatever `link` is on PATH). They name system
    // folders, not secrets; the profile-like ones point into the temp dir instead.
    if cfg!(windows) {
        for k in [
            "SystemRoot",
            "windir",
            "PATHEXT",
            "COMSPEC",
            "NUMBER_OF_PROCESSORS",
            "ProgramData",
            "ProgramFiles",
            "ProgramFiles(x86)",
            "ProgramW6432",
        ] {
            if let Some(v) = std::env::var_os(k) {
                set(k, v);
            }
        }
        let tmp = root.join("tmp");
        set("TEMP", tmp.clone().into_os_string());
        set("TMP", tmp.into_os_string());
        set("USERPROFILE", home.as_os_str().to_owned());
        set(
            "APPDATA",
            home.join("AppData").join("Roaming").into_os_string(),
        );
        set(
            "LOCALAPPDATA",
            home.join("AppData").join("Local").into_os_string(),
        );
    }
    match language {
        Language::Python => set("PYTHONDONTWRITEBYTECODE", "1".into()),
        Language::TypeScript | Language::JavaScript => set("DO_NOT_TRACK", "1".into()),
        Language::Rust => {
            // The rustup proxy needs to find the installed toolchains (read-only); everything
            // cargo writes goes to the temp dir.
            let user_home = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
            let rustup = std::env::var_os("RUSTUP_HOME")
                .map(PathBuf::from)
                .or_else(|| std::env::var_os(user_home).map(|h| PathBuf::from(h).join(".rustup")));
            if let Some(r) = rustup {
                set("RUSTUP_HOME", r.into_os_string());
            }
            set("CARGO_HOME", root.join("cargo").into_os_string());
            set("CARGO_TARGET_DIR", root.join("target").into_os_string());
            set("CARGO_NET_OFFLINE", "true".into());
        }
        Language::Go => {
            set("GOCACHE", root.join("gocache").into_os_string());
            set("GOPATH", root.join("gopath").into_os_string());
            set("GOTOOLCHAIN", "local".into());
            set("GOPROXY", "off".into());
            set("GOFLAGS", "-mod=mod".into());
            set("CGO_ENABLED", "0".into());
        }
    }
    env
}

async fn drain<R: tokio::io::AsyncRead + Unpin>(mut r: R) -> Vec<u8> {
    let mut kept = Vec::new();
    let mut buf = [0u8; 8192];
    loop {
        match r.read(&mut buf).await {
            Ok(0) | Err(_) => break,
            Ok(n) => {
                // Keep reading past the cap so a chatty process cannot block on a full pipe.
                let room = PARSE_CAP.saturating_sub(kept.len());
                kept.extend_from_slice(&buf[..n.min(room)]);
            }
        }
    }
    kept
}

#[cfg(unix)]
fn kill_group(pid: Option<u32>) {
    let Some(pid) = pid.and_then(|p| i32::try_from(p).ok()) else {
        return;
    };
    // ESRCH just means the group is already gone.
    let _ = nix::sys::signal::killpg(
        nix::unistd::Pid::from_raw(pid),
        nix::sys::signal::Signal::SIGKILL,
    );
}

/// Windows has no process groups to signal; `taskkill /T` walks the tree by parent pid instead.
/// The caller still holds the child's handle, so the pid cannot have been reused by now.
/// Without a Job Object (which needs `unsafe`), descendants whose parent already exited are
/// out of reach; the drain grace period bounds how long they can hold the pipes open.
#[cfg(windows)]
fn kill_group(pid: Option<u32>) {
    let Some(pid) = pid else {
        return;
    };
    let status = std::process::Command::new("taskkill")
        .args(["/T", "/F", "/PID", &pid.to_string()])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
    // A non-zero exit just means the tree was already gone.
    if let Err(e) = status {
        tracing::warn!("could not run taskkill for pid {pid}: {e}");
    }
}

/// Runs the language's fixed test command over `files` in a fresh temp directory.
///
/// `files` is the whole project (starter or solution, plus tests); Cargo.toml / go.mod are
/// generated here. Missing toolchain is `RunError::ToolchainMissing`. A project that does not
/// build or runs no tests is reported as one failed test, so "starter fails" and "learner
/// submission fails" hold for compile errors too.
pub async fn run_tests(
    language: Language,
    files: &[SourceFile],
    limits: &RunLimits,
) -> Result<RunOutcome, RunError> {
    let program = toolchain_program(language);
    let program_path =
        find_on_path(program).ok_or(RunError::ToolchainMissing { language, program })?;

    let tmp = tempfile::Builder::new()
        .prefix("tutorio-run-")
        .tempdir()
        .map_err(|e| RunError::Io(format!("create temp dir: {e}")))?;
    let root = tmp.path().to_path_buf();
    let work = root.join("work");
    let home = root.join("home");
    for d in [&work, &home, &root.join("tmp")] {
        std::fs::create_dir_all(d)
            .map_err(|e| RunError::Io(format!("create {}: {e}", d.display())))?;
    }
    write_files(&work, &generated_files(language))?;
    write_files(&work, files)?;

    let env = environment(language, &root, &home);
    let bwrap = bwrap_usable();
    let mut cmd = match &bwrap {
        Some(bwrap) => {
            let mut c = Command::new(bwrap);
            c.args(["--unshare-all", "--die-with-parent", "--new-session"])
                .args([
                    "--ro-bind",
                    "/",
                    "/",
                    "--dev",
                    "/dev",
                    "--proc",
                    "/proc",
                    "--tmpfs",
                    "/tmp",
                ])
                .arg("--bind")
                .arg(&root)
                .arg(&root)
                .arg("--chdir")
                .arg(&work)
                .arg("--")
                .arg(&program_path);
            c
        }
        None => Command::new(&program_path),
    };
    cmd.args(command_for(language))
        .current_dir(&work)
        .env_clear()
        .envs(env)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    // Own process group, so a timeout can kill everything the tests spawned.
    #[cfg(unix)]
    cmd.process_group(0);

    let mut child = cmd
        .spawn()
        .map_err(|e| RunError::Io(format!("start {program}: {e}")))?;
    let pid = child.id();
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| RunError::Io("no stdout pipe".into()))?;
    let stderr = child
        .stderr
        .take()
        .ok_or_else(|| RunError::Io("no stderr pipe".into()))?;
    let out_task = tokio::spawn(drain(stdout));
    let err_task = tokio::spawn(drain(stderr));

    let (status, timed_out) = match tokio::time::timeout(limits.timeout, child.wait()).await {
        Ok(Ok(status)) => (Some(status), false),
        Ok(Err(e)) => return Err(RunError::Io(format!("wait for {program}: {e}"))),
        Err(_) => {
            kill_group(pid);
            // Reap the leader so it does not linger as a zombie.
            let _ = child.wait().await;
            (None, true)
        }
    };
    // Also on normal exit: tests may have left background children holding the pipes.
    kill_group(pid);

    let grace = Duration::from_secs(2);
    let stdout = tokio::time::timeout(grace, out_task)
        .await
        .ok()
        .and_then(Result::ok)
        .unwrap_or_default();
    let stderr = tokio::time::timeout(grace, err_task)
        .await
        .ok()
        .and_then(Result::ok)
        .unwrap_or_default();
    let mut combined = String::from_utf8_lossy(&stdout).into_owned();
    if !stderr.is_empty() {
        if !combined.is_empty() && !combined.ends_with('\n') {
            combined.push('\n');
        }
        combined.push_str(&String::from_utf8_lossy(&stderr));
    }

    let exit_ok = status.is_some_and(|s| s.success());
    let (mut passed, mut failed) =
        parse_counts(language, &combined).unwrap_or(if exit_ok { (1, 0) } else { (0, 1) });
    if !exit_ok && !timed_out && failed == 0 {
        // Non-zero exit with no failed test reported: it did not build, or crashed.
        failed = 1;
    }
    if passed + failed == 0 && !timed_out {
        // No tests ran. Treat that as a failure rather than as nothing to grade.
        failed = 1;
        passed = 0;
    }
    let mut output = truncate_output(&combined, limits.output_cap);
    if timed_out {
        output.push_str(&format!(
            "\n[timed out after {}s and was killed]",
            limits.timeout.as_secs()
        ));
    }
    drop(tmp);
    Ok(RunOutcome {
        run: TestRun {
            passed,
            failed,
            timed_out,
            output,
        },
        sandbox: if bwrap.is_some() {
            Sandbox::Bubblewrap
        } else {
            Sandbox::None
        },
    })
}

/// Keeps the start and the end of long output: the start has the first error, the end has the
/// summary line.
pub fn truncate_output(s: &str, cap: usize) -> String {
    if s.len() <= cap {
        return s.to_string();
    }
    const MARK: &str = "\n[... output truncated ...]\n";
    let budget = cap.saturating_sub(MARK.len());
    let head_len = budget / 4;
    let tail_len = budget - head_len;
    let mut head_end = head_len;
    while !s.is_char_boundary(head_end) {
        head_end -= 1;
    }
    let mut tail_start = s.len() - tail_len;
    while !s.is_char_boundary(tail_start) {
        tail_start += 1;
    }
    format!("{}{MARK}{}", &s[..head_end], &s[tail_start..])
}

// ───────────────────────── parsing ─────────────────────────

fn leading_number(s: &str) -> Option<u32> {
    let digits: String = s
        .trim_start()
        .chars()
        .take_while(char::is_ascii_digit)
        .collect();
    digits.parse().ok()
}

/// Number written before `word` in a fragment like "FAILED (failures=2, errors=1)" or "3 passed".
fn number_before(fragment: &str, word: &str) -> Option<u32> {
    let idx = fragment.find(word)?;
    let before = fragment[..idx].trim_end();
    let digits: String = before
        .chars()
        .rev()
        .take_while(char::is_ascii_digit)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect();
    digits.parse().ok()
}

/// (passed, failed) from a runner's output, or `None` when it cannot be read.
pub fn parse_counts(language: Language, out: &str) -> Option<(u32, u32)> {
    match language {
        Language::Python => parse_unittest(out),
        Language::TypeScript | Language::JavaScript => parse_bun(out),
        Language::Rust => parse_cargo(out),
        Language::Go => parse_go(out),
    }
}

fn parse_unittest(out: &str) -> Option<(u32, u32)> {
    let ran = out.lines().find_map(|l| {
        let rest = l.strip_prefix("Ran ")?;
        rest.contains(" test")
            .then(|| leading_number(rest))
            .flatten()
    })?;
    let mut failed = 0;
    let mut skipped = 0;
    if let Some(line) = out
        .lines()
        .rev()
        .find(|l| l.starts_with("FAILED (") || l.starts_with("OK ("))
    {
        for part in line.split(['(', ')', ',']) {
            let part = part.trim();
            if let Some(n) = part
                .strip_prefix("failures=")
                .and_then(|n| n.parse::<u32>().ok())
            {
                failed += n;
            } else if let Some(n) = part
                .strip_prefix("errors=")
                .and_then(|n| n.parse::<u32>().ok())
            {
                failed += n;
            } else if let Some(n) = part
                .strip_prefix("skipped=")
                .and_then(|n| n.parse::<u32>().ok())
            {
                skipped += n;
            }
        }
    }
    Some((ran.saturating_sub(failed + skipped), failed))
}

fn parse_bun(out: &str) -> Option<(u32, u32)> {
    let (mut pass, mut fail) = (None, None);
    for l in out.lines() {
        let l = l.trim();
        if let Some(n) = l.strip_suffix(" pass").and_then(|n| n.parse::<u32>().ok()) {
            pass = Some(n);
        } else if let Some(n) = l.strip_suffix(" fail").and_then(|n| n.parse::<u32>().ok()) {
            fail = Some(n);
        }
    }
    (pass.is_some() || fail.is_some()).then(|| (pass.unwrap_or(0), fail.unwrap_or(0)))
}

fn parse_cargo(out: &str) -> Option<(u32, u32)> {
    let (mut passed, mut failed, mut seen) = (0, 0, false);
    for l in out.lines().filter(|l| l.starts_with("test result:")) {
        seen = true;
        for part in l.split(';') {
            if let Some(n) = number_before(part, " passed") {
                passed += n;
            } else if let Some(n) = number_before(part, " failed") {
                failed += n;
            }
        }
    }
    seen.then_some((passed, failed))
}

fn parse_go(out: &str) -> Option<(u32, u32)> {
    // Top-level results only: subtests are indented and roll up into their parent.
    let (mut passed, mut failed, mut seen) = (0, 0, false);
    for l in out.lines() {
        if l.starts_with("--- PASS:") {
            passed += 1;
            seen = true;
        } else if l.starts_with("--- FAIL:") {
            failed += 1;
            seen = true;
        }
    }
    seen.then_some((passed, failed))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unittest_counts() {
        let ok = "..\n----------------------------------------------------------------------\nRan 2 tests in 0.000s\n\nOK\n";
        assert_eq!(parse_counts(Language::Python, ok), Some((2, 0)));
        let bad = "F.E\n======\nRan 3 tests in 0.001s\n\nFAILED (failures=1, errors=1)\n";
        assert_eq!(parse_counts(Language::Python, bad), Some((1, 2)));
        let skip = "Ran 3 tests in 0.001s\n\nOK (skipped=1)\n";
        assert_eq!(parse_counts(Language::Python, skip), Some((2, 0)));
        assert_eq!(parse_counts(Language::Python, "Traceback...\n"), None);
    }

    #[test]
    fn bun_counts() {
        let out = "a.test.ts:\n(pass) a [0.05ms]\n(fail) b\n\n 1 pass\n 1 fail\n 2 expect() calls\nRan 2 tests across 1 file. [167.00ms]\n";
        assert_eq!(parse_counts(Language::TypeScript, out), Some((1, 1)));
        assert_eq!(
            parse_counts(Language::JavaScript, " 4 pass\n 0 fail\n"),
            Some((4, 0))
        );
        assert_eq!(parse_counts(Language::TypeScript, "error: boom\n"), None);
    }

    #[test]
    fn cargo_counts_sum_over_targets() {
        let out = "running 1 test\ntest a ... ok\n\ntest result: ok. 1 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s\n\ntest result: FAILED. 2 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s\n";
        assert_eq!(parse_counts(Language::Rust, out), Some((3, 1)));
        assert_eq!(
            parse_counts(Language::Rust, "error[E0425]: cannot find value"),
            None
        );
    }

    #[test]
    fn go_counts_top_level_only() {
        let out = "=== RUN   TestA\n--- PASS: TestA (0.00s)\n=== RUN   TestB\n=== RUN   TestB/sub\n    --- FAIL: TestB/sub (0.00s)\n--- FAIL: TestB (0.00s)\nFAIL\n";
        assert_eq!(parse_counts(Language::Go, out), Some((1, 1)));
        assert_eq!(
            parse_counts(Language::Go, "FAIL\ttask [build failed]\n"),
            None
        );
    }

    #[test]
    fn truncation_keeps_head_and_tail_on_char_boundaries() {
        let s = format!("{}{}{}", "a".repeat(500), "é".repeat(500), "z".repeat(500));
        let t = truncate_output(&s, 300);
        assert!(t.len() <= 300);
        assert!(t.starts_with("aaa") && t.ends_with("zzz"));
        assert!(t.contains("truncated"));
        assert_eq!(truncate_output("short", 300), "short");
    }

    #[test]
    fn toolchain_programs_are_fixed() {
        assert_eq!(
            toolchain_program(Language::Python),
            if cfg!(windows) { "python" } else { "python3" }
        );
        assert_eq!(toolchain_program(Language::TypeScript), "bun");
        assert_eq!(toolchain_program(Language::JavaScript), "bun");
        assert_eq!(toolchain_program(Language::Rust), "cargo");
        assert_eq!(toolchain_program(Language::Go), "go");
    }
}

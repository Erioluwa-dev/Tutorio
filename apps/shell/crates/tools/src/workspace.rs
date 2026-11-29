//! The learner's files. The tool server writes the starter once and afterwards only reads:
//! no tool writes learner files, and every read stays inside one workspace directory.

use std::path::{Path, PathBuf};

use contracts::SourceFile;

pub(crate) const MAX_FILES: usize = 200;
pub(crate) const MAX_FILE_BYTES: u64 = 256 * 1024;
pub(crate) const MAX_TOTAL_BYTES: usize = 2 * 1024 * 1024;

/// Build and tool-cache directories a runner or editor may leave behind; not part of the work.
const SKIP_DIRS: [&str; 6] = [
    "__pycache__",
    "node_modules",
    "target",
    ".git",
    ".pytest_cache",
    ".mypy_cache",
];

/// What a written answer starts as; an unchanged file is not a submission.
pub(crate) const ANSWER_FILE: &str = "answer.md";
pub(crate) const ANSWER_TEMPLATE: &str = "# Your answer\n\nWrite your answer here.\n";

#[derive(Debug, Default)]
pub(crate) struct Snapshot {
    pub files: Vec<SourceFile>,
    /// Things left out and why (symlinks, binary files, oversized files), shown to the reader.
    pub notes: Vec<String>,
}

/// Writes starter files under `dir`, creating it. Paths are re-validated here even though
/// `verify` checked them, because this is the place that touches the disk.
pub(crate) fn write_files(dir: &Path, files: &[SourceFile]) -> Result<(), String> {
    std::fs::create_dir_all(dir).map_err(|e| format!("create {}: {e}", dir.display()))?;
    for f in files {
        verify::check_relative_path(&f.path)?;
        let target = dir.join(&f.path);
        if let Some(parent) = target.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("create {}: {e}", parent.display()))?;
        }
        std::fs::write(&target, &f.content)
            .map_err(|e| format!("write {}: {e}", target.display()))?;
    }
    Ok(())
}

/// Reads every regular text file under `dir`. Symlinks are never followed (a link could point
/// outside the workspace), and each file's canonical path must stay under the canonical root.
pub(crate) fn snapshot(dir: &Path) -> Result<Snapshot, String> {
    let root = dir
        .canonicalize()
        .map_err(|e| format!("workspace {} is not readable: {e}", dir.display()))?;
    let mut snap = Snapshot::default();
    let mut total = 0usize;
    let mut stack: Vec<PathBuf> = vec![root.clone()];
    while let Some(current) = stack.pop() {
        let entries =
            std::fs::read_dir(&current).map_err(|e| format!("read {}: {e}", current.display()))?;
        for entry in entries {
            let entry = entry.map_err(|e| format!("read {}: {e}", current.display()))?;
            let path = entry.path();
            let rel = path
                .strip_prefix(&root)
                .map_or_else(|_| path.display().to_string(), rel_string);
            let meta = std::fs::symlink_metadata(&path).map_err(|e| format!("stat {rel}: {e}"))?;
            if meta.file_type().is_symlink() {
                snap.notes
                    .push(format!("`{rel}` is a symlink and was skipped"));
            } else if meta.is_dir() {
                let name = entry.file_name();
                if SKIP_DIRS.iter().any(|s| name == *s) {
                    continue;
                }
                stack.push(path);
            } else if meta.is_file() {
                // Belt and braces: the walk never follows links, but check where the file really is.
                let real = path
                    .canonicalize()
                    .map_err(|e| format!("resolve {rel}: {e}"))?;
                if !real.starts_with(&root) {
                    snap.notes.push(format!(
                        "`{rel}` resolves outside the workspace and was skipped"
                    ));
                    continue;
                }
                if meta.len() > MAX_FILE_BYTES {
                    snap.notes.push(format!("`{rel}` is {} bytes, over the {MAX_FILE_BYTES} byte limit, and was skipped", meta.len()));
                    continue;
                }
                let bytes = std::fs::read(&real).map_err(|e| format!("read {rel}: {e}"))?;
                let Ok(content) = String::from_utf8(bytes) else {
                    snap.notes
                        .push(format!("`{rel}` is not UTF-8 text and was skipped"));
                    continue;
                };
                total += content.len();
                if snap.files.len() >= MAX_FILES {
                    return Err(format!("the workspace has more than {MAX_FILES} files"));
                }
                if total > MAX_TOTAL_BYTES {
                    return Err(format!(
                        "the workspace is larger than {MAX_TOTAL_BYTES} bytes of text"
                    ));
                }
                snap.files.push(SourceFile { path: rel, content });
            }
        }
    }
    snap.files.sort_by(|a, b| a.path.cmp(&b.path));
    snap.notes.sort();
    Ok(snap)
}

fn rel_string(p: &Path) -> String {
    p.components()
        .map(|c| c.as_os_str().to_string_lossy().into_owned())
        .collect::<Vec<_>>()
        .join("/")
}

#[cfg(test)]
mod tests {
    #![allow(clippy::expect_used)]
    use super::*;

    fn f(path: &str, content: &str) -> SourceFile {
        SourceFile {
            path: path.into(),
            content: content.into(),
        }
    }

    #[test]
    fn write_then_snapshot_round_trips() {
        let dir = tempfile::tempdir().expect("tmp");
        let ws = dir.path().join("ws");
        write_files(&ws, &[f("a.py", "x = 1\n"), f("pkg/b.py", "y = 2\n")]).expect("write");
        let snap = snapshot(&ws).expect("snap");
        assert_eq!(
            snap.files,
            vec![f("a.py", "x = 1\n"), f("pkg/b.py", "y = 2\n")]
        );
        assert!(snap.notes.is_empty());
    }

    #[test]
    fn write_refuses_escaping_paths() {
        let dir = tempfile::tempdir().expect("tmp");
        let ws = dir.path().join("ws");
        assert!(write_files(&ws, &[f("../evil", "x")]).is_err());
        assert!(write_files(&ws, &[f("/abs", "x")]).is_err());
        assert!(!dir.path().join("evil").exists());
    }

    // Creating symlinks on Windows needs Developer Mode or admin rights.
    #[cfg(unix)]
    #[test]
    fn symlinks_are_not_followed_and_junk_dirs_are_skipped() {
        let dir = tempfile::tempdir().expect("tmp");
        let secret = dir.path().join("secret.txt");
        std::fs::write(&secret, "top secret").expect("write");
        let ws = dir.path().join("ws");
        write_files(&ws, &[f("a.py", "ok"), f("__pycache__/a.pyc", "junk")]).expect("write");
        std::os::unix::fs::symlink(&secret, ws.join("link.txt")).expect("link file");
        std::os::unix::fs::symlink(dir.path(), ws.join("linkdir")).expect("link dir");
        let snap = snapshot(&ws).expect("snap");
        assert_eq!(snap.files, vec![f("a.py", "ok")]);
        assert_eq!(snap.notes.len(), 2, "{:?}", snap.notes);
        assert!(snap.notes.iter().all(|n| n.contains("symlink")));
    }

    #[test]
    fn binary_and_oversized_files_are_skipped_with_a_note() {
        let dir = tempfile::tempdir().expect("tmp");
        let ws = dir.path().join("ws");
        write_files(&ws, &[f("a.txt", "ok")]).expect("write");
        std::fs::write(ws.join("bin.dat"), [0xff, 0xfe, 0x00]).expect("bin");
        std::fs::write(
            ws.join("big.txt"),
            vec![b'a'; (MAX_FILE_BYTES as usize) + 1],
        )
        .expect("big");
        let snap = snapshot(&ws).expect("snap");
        assert_eq!(snap.files.len(), 1);
        assert_eq!(snap.notes.len(), 2, "{:?}", snap.notes);
    }

    #[test]
    fn too_many_files_is_an_error() {
        let dir = tempfile::tempdir().expect("tmp");
        let ws = dir.path().join("ws");
        let files: Vec<SourceFile> = (0..=MAX_FILES)
            .map(|i| f(&format!("f{i}.txt"), "x"))
            .collect();
        write_files(&ws, &files).expect("write");
        assert!(snapshot(&ws).is_err());
    }

    #[test]
    fn missing_workspace_is_an_error() {
        let dir = tempfile::tempdir().expect("tmp");
        assert!(snapshot(&dir.path().join("nope")).is_err());
    }
}

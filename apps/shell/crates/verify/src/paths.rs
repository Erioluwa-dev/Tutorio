use contracts::SourceFile;

pub const MAX_PATH_LEN: usize = 200;
const MAX_COMPONENT_LEN: usize = 100;

/// A path an agent may name: relative, normalised, no `..`, no absolute or drive-letter forms.
/// Everything the agent supplies as a path goes through here before it touches the disk.
pub fn check_relative_path(path: &str) -> Result<(), String> {
    let shown = || format!("path `{}`", path.escape_debug());
    if path.is_empty() {
        return Err("a file path is empty".to_string());
    }
    if path.len() > MAX_PATH_LEN {
        return Err(format!("{} is longer than {MAX_PATH_LEN} bytes", shown()));
    }
    if path.chars().any(|c| c.is_control()) {
        return Err(format!("{} contains control characters", shown()));
    }
    if path.contains('\\') {
        return Err(format!("{} uses a backslash; use `/` separators", shown()));
    }
    if path.starts_with('/') {
        return Err(format!("{} is absolute; paths must be relative", shown()));
    }
    let bytes = path.as_bytes();
    if bytes.len() >= 2 && bytes[1] == b':' && bytes[0].is_ascii_alphabetic() {
        return Err(format!(
            "{} looks like a drive path; paths must be relative",
            shown()
        ));
    }
    for part in path.split('/') {
        match part {
            "" => {
                return Err(format!(
                    "{} is not normalised (empty segment, `//` or trailing `/`)",
                    shown()
                ));
            }
            "." => return Err(format!("{} is not normalised (contains `.`)", shown())),
            ".." => return Err(format!("{} contains `..`", shown())),
            p if p.len() > MAX_COMPONENT_LEN => {
                return Err(format!(
                    "{} has a segment longer than {MAX_COMPONENT_LEN} bytes",
                    shown()
                ));
            }
            _ => {}
        }
    }
    Ok(())
}

/// `overlay` replaces files of the same path in `base` and adds the rest. Used to lay a
/// reference, a solver's answer, or hidden tests over the starter files; later layers win, so
/// hidden tests applied last cannot be overridden by a learner's or solver's file.
pub fn merge_files(base: &[SourceFile], overlay: &[SourceFile]) -> Vec<SourceFile> {
    let mut out: Vec<SourceFile> = base.to_vec();
    for f in overlay {
        match out.iter_mut().find(|o| o.path == f.path) {
            Some(existing) => existing.content = f.content.clone(),
            None => out.push(f.clone()),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_plain_relative_paths() {
        for p in [
            "a.py",
            "src/lib.rs",
            "tests/test_x.py",
            "a/b/c.txt",
            ".hidden",
            "weird name.py",
        ] {
            assert!(check_relative_path(p).is_ok(), "{p}");
        }
    }

    #[test]
    fn rejects_escapes_and_odd_forms() {
        for p in [
            "",
            "/etc/passwd",
            "../x",
            "a/../x",
            "a/..",
            "./a",
            "a/./b",
            "a//b",
            "a/",
            "C:\\x",
            "C:/x",
            "a\\b",
            "a\0b",
            "a\nb",
        ] {
            assert!(check_relative_path(p).is_err(), "{p:?}");
        }
        assert!(check_relative_path(&"a".repeat(201)).is_err());
        assert!(check_relative_path(&format!("{}/x", "d".repeat(101))).is_err());
    }

    #[test]
    fn merge_replaces_and_appends() {
        let f = |p: &str, c: &str| SourceFile {
            path: p.into(),
            content: c.into(),
        };
        let merged = merge_files(&[f("a", "1"), f("b", "2")], &[f("b", "3"), f("c", "4")]);
        assert_eq!(merged, vec![f("a", "1"), f("b", "3"), f("c", "4")]);
    }
}

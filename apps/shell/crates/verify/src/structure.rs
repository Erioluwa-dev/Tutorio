use std::collections::HashSet;

use contracts::{CheckKind, CheckRecord, CodeTask, Language, SourceFile, Task, WrittenTask};

use crate::paths::check_relative_path;

pub const MAX_FILES: usize = 20;
pub const MAX_FILE_BYTES: usize = 64 * 1024;
pub const MAX_TOTAL_BYTES: usize = 256 * 1024;
pub const MAX_HINTS: usize = 3;
/// Shorter lines are too generic ("return result") to count as a leaked solution.
const MIN_LEAK_LINE: usize = 20;

fn collapse(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn check_files(label: &str, files: &[SourceFile], min: usize, problems: &mut Vec<String>) {
    if files.len() < min {
        problems.push(format!("{label}: needs at least {min} file(s)"));
    }
    if files.len() > MAX_FILES {
        problems.push(format!(
            "{label}: {} files, the limit is {MAX_FILES}",
            files.len()
        ));
    }
    let mut seen = HashSet::new();
    let mut total = 0usize;
    for f in files {
        if let Err(e) = check_relative_path(&f.path) {
            problems.push(format!("{label}: {e}"));
        } else if !seen.insert(f.path.as_str()) {
            problems.push(format!("{label}: `{}` appears twice", f.path));
        }
        if f.content.len() > MAX_FILE_BYTES {
            problems.push(format!(
                "{label}: `{}` is {} bytes, the limit is {MAX_FILE_BYTES}",
                f.path,
                f.content.len()
            ));
        }
        total += f.content.len();
    }
    if total > MAX_TOTAL_BYTES {
        problems.push(format!(
            "{label}: {total} bytes in total, the limit is {MAX_TOTAL_BYTES}"
        ));
    }
}

fn basename(path: &str) -> &str {
    path.rsplit('/').next().unwrap_or(path)
}

/// Files the generated project must not supply: they would let a task change which command runs
/// or pull in dependencies, and the runner provides them itself where needed.
fn forbidden_for(language: Language, path: &str) -> Option<&'static str> {
    let base = basename(path);
    match language {
        Language::Rust
            if matches!(base, "Cargo.toml" | "Cargo.lock" | "build.rs")
                || path.starts_with(".cargo/") =>
        {
            Some(
                "Rust tasks run in a generated dependency-free crate named `task`; do not supply Cargo.toml, Cargo.lock, build.rs or .cargo/",
            )
        }
        Language::Go
            if matches!(base, "go.mod" | "go.sum" | "go.work") || path.starts_with("vendor/") =>
        {
            Some(
                "Go tasks run in a generated module named `task`; do not supply go.mod, go.sum, go.work or vendor/",
            )
        }
        Language::TypeScript | Language::JavaScript
            if matches!(
                base,
                "package.json" | "bunfig.toml" | "bun.lock" | "bun.lockb"
            ) || path.starts_with("node_modules/") =>
        {
            Some(
                "TypeScript/JavaScript tasks use only bun's built-in test runner; do not supply package.json, bunfig.toml or node_modules/",
            )
        }
        _ => None,
    }
}

/// Whether `path` would be picked up as a test file by the language's fixed runner.
fn is_test_file(language: Language, path: &str) -> bool {
    let base = basename(path);
    match language {
        Language::Python => base.starts_with("test") && base.ends_with(".py"),
        Language::TypeScript | Language::JavaScript => [".test.", ".spec.", "_test.", "_spec."]
            .iter()
            .any(|m| base.contains(m)),
        Language::Rust => base.ends_with(".rs"),
        Language::Go => base.ends_with("_test.go"),
    }
}

/// Trimmed, whitespace-collapsed lines worth matching against a hint.
fn lines_of(files: &[SourceFile]) -> Vec<String> {
    files
        .iter()
        .flat_map(|f| f.content.lines())
        .map(collapse)
        .filter(|l| l.len() >= MIN_LEAK_LINE)
        .collect()
}

fn is_assertion(line: &str) -> bool {
    ["assert", "expect", "toBe", "t.Error", "t.Fatal"]
        .iter()
        .any(|m| line.contains(m))
}

fn check_hints(hints: &[String], task: Option<&CodeTask>, problems: &mut Vec<String>) {
    if hints.len() > MAX_HINTS {
        problems.push(format!(
            "hints: {} given, the limit is {MAX_HINTS}",
            hints.len()
        ));
    }
    // Lines that exist only in the solution (not already in the starter) are what a hint must not quote.
    let (solution_lines, assertion_lines) = match task {
        Some(t) => {
            let starter: HashSet<String> = lines_of(&t.starter).into_iter().collect();
            let solution = lines_of(&t.reference)
                .into_iter()
                .filter(|l| !starter.contains(l))
                .collect();
            let assertions = lines_of(&t.hidden_tests)
                .into_iter()
                .filter(|l| is_assertion(l))
                .collect();
            (solution, assertions)
        }
        None => (Vec::new(), Vec::new()),
    };
    for (i, hint) in hints.iter().enumerate() {
        let n = i + 1;
        if hint.trim().is_empty() {
            problems.push(format!("hint {n} is empty"));
            continue;
        }
        let flat = collapse(hint);
        if let Some(line) = solution_lines.iter().find(|l| flat.contains(l.as_str())) {
            problems.push(format!("hint {n} quotes the reference solution (`{}`); hints must guide, not give the answer", clip(line)));
        }
        if let Some(line) = assertion_lines.iter().find(|l| flat.contains(l.as_str())) {
            problems.push(format!(
                "hint {n} quotes a hidden test assertion (`{}`)",
                clip(line)
            ));
        }
    }
}

fn clip(s: &str) -> String {
    if s.chars().count() <= 60 {
        s.to_string()
    } else {
        format!("{}...", s.chars().take(60).collect::<String>())
    }
}

fn code_problems(task: &CodeTask, hints: &[String]) -> Vec<String> {
    let mut problems = Vec::new();
    if task.prompt_markdown.trim().is_empty() {
        problems.push("the task prompt is empty".to_string());
    }
    check_files("starter", &task.starter, 1, &mut problems);
    check_files("reference", &task.reference, 1, &mut problems);
    check_files("hidden_tests", &task.hidden_tests, 1, &mut problems);

    for (label, files) in [
        ("starter", &task.starter),
        ("reference", &task.reference),
        ("hidden_tests", &task.hidden_tests),
    ] {
        for f in files {
            if let Some(why) = forbidden_for(task.language, &f.path) {
                problems.push(format!("{label}: `{}`: {why}", f.path));
            }
        }
    }
    for t in &task.hidden_tests {
        if task.starter.iter().any(|s| s.path == t.path) {
            problems.push(format!(
                "hidden test `{}` has the same path as a starter file",
                t.path
            ));
        }
    }
    if !task.hidden_tests.is_empty()
        && !task
            .hidden_tests
            .iter()
            .any(|f| is_test_file(task.language, &f.path))
    {
        problems.push(match task.language {
            Language::Python => "hidden_tests: no file named test*.py, so `python3 -m unittest discover` would find nothing",
            Language::TypeScript | Language::JavaScript => "hidden_tests: no file named *.test.* or *.spec.*, so `bun test` would find nothing",
            Language::Rust => "hidden_tests: no .rs test file",
            Language::Go => "hidden_tests: no file named *_test.go, so `go test` would find nothing",
        }
        .to_string());
    }
    if task.language == Language::Rust
        && !task
            .starter
            .iter()
            .chain(&task.reference)
            .any(|f| f.path == "src/lib.rs")
    {
        problems.push("Rust tasks need `src/lib.rs` (the generated crate is a library named `task`; tests use `task::...`)".to_string());
    }
    if let Some(r) = &task.rubric {
        problems.extend(
            engine::rubric_problems(r)
                .into_iter()
                .map(|p| format!("rubric: {p}")),
        );
    }
    check_hints(hints, Some(task), &mut problems);
    problems
}

fn written_problems(task: &WrittenTask, hints: &[String]) -> Vec<String> {
    let mut problems = Vec::new();
    if task.prompt_markdown.trim().is_empty() {
        problems.push("the task prompt is empty".to_string());
    }
    problems.extend(
        engine::rubric_problems(&task.rubric)
            .into_iter()
            .map(|p| format!("rubric: {p}")),
    );
    check_hints(hints, None, &mut problems);
    problems
}

/// Every structural problem with a task and its hints; empty when it is well formed.
pub fn structure_problems(task: &Task, hints: &[String]) -> Vec<String> {
    match task {
        Task::Code(c) => code_problems(c, hints),
        Task::Written(w) => written_problems(w, hints),
    }
}

/// The `Structure` check as a record.
pub fn check_structure(task: &Task, hints: &[String]) -> CheckRecord {
    let problems = structure_problems(task, hints);
    if problems.is_empty() {
        CheckRecord {
            check: CheckKind::Structure,
            ok: true,
            detail: "paths, sizes, hints and rubric are well formed".into(),
        }
    } else {
        CheckRecord {
            check: CheckKind::Structure,
            ok: false,
            detail: problems.join("; "),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use contracts::{Rubric, RubricCriterion};

    fn f(path: &str, content: &str) -> SourceFile {
        SourceFile {
            path: path.into(),
            content: content.into(),
        }
    }

    fn rubric() -> Rubric {
        Rubric {
            criteria: vec![RubricCriterion {
                id: "a".into(),
                description: "d".into(),
                essential: true,
            }],
        }
    }

    fn task() -> CodeTask {
        CodeTask {
            language: Language::Python,
            prompt_markdown: "Write add".into(),
            starter: vec![f(
                "add.py",
                "def add(a, b):\n    raise NotImplementedError\n",
            )],
            reference: vec![f(
                "add.py",
                "def add(a, b):\n    return a + b + 0  # the reference solution\n",
            )],
            hidden_tests: vec![f(
                "test_add.py",
                "from add import add\nimport unittest\nclass T(unittest.TestCase):\n    def test_a(self):\n        self.assertEqual(add(1, 2), 3)\n",
            )],
            rubric: None,
        }
    }

    fn problems(t: &CodeTask, hints: &[&str]) -> String {
        let hints: Vec<String> = hints.iter().map(|h| h.to_string()).collect();
        structure_problems(&Task::Code(t.clone()), &hints).join(" | ")
    }

    #[test]
    fn a_good_task_has_no_problems() {
        assert_eq!(problems(&task(), &["Think about what `+` does."]), "");
    }

    #[test]
    fn bad_paths_are_reported() {
        for bad in ["../x.py", "/abs.py", "a/../b.py", "C:/x.py"] {
            let mut t = task();
            t.starter.push(f(bad, "x"));
            assert!(problems(&t, &[]).contains("starter:"), "{bad}");
        }
    }

    #[test]
    fn duplicate_paths_and_size_limits() {
        let mut t = task();
        t.starter.push(f("add.py", "dup"));
        assert!(problems(&t, &[]).contains("appears twice"));
        let mut t = task();
        t.starter[0].content = "x".repeat(MAX_FILE_BYTES + 1);
        assert!(problems(&t, &[]).contains("the limit is"));
        let mut t = task();
        t.starter = (0..=MAX_FILES)
            .map(|i| f(&format!("f{i}.py"), "x"))
            .collect();
        assert!(problems(&t, &[]).contains("files, the limit is"));
    }

    #[test]
    fn hints_must_not_quote_the_solution_or_assertions() {
        let leak = "Try: return a + b + 0  # the reference solution";
        assert!(problems(&task(), &[leak]).contains("quotes the reference solution"));
        let leak = "The test does self.assertEqual(add(1, 2), 3) so match it";
        assert!(problems(&task(), &[leak]).contains("hidden test assertion"));
        // Whitespace differences do not hide a leak.
        let leak = "return   a +   b + 0 # the reference solution";
        assert!(problems(&task(), &[leak]).contains("quotes the reference solution"));
        // Lines the starter already shows are fine to mention.
        assert_eq!(problems(&task(), &["def add(a, b): is given to you"]), "");
        assert!(problems(&task(), &["a", "b", "c", "d"]).contains("limit is 3"));
        assert!(problems(&task(), &["  "]).contains("empty"));
    }

    #[test]
    fn hidden_tests_must_be_discoverable_and_not_collide() {
        let mut t = task();
        t.hidden_tests[0].path = "checks.py".into();
        assert!(problems(&t, &[]).contains("test*.py"));
        let mut t = task();
        t.starter.push(f("test_add.py", "# starter copy"));
        assert!(problems(&t, &[]).contains("same path as a starter file"));
    }

    #[test]
    fn language_specific_manifests_are_refused() {
        let mut t = task();
        t.language = Language::Rust;
        t.starter = vec![f(
            "src/lib.rs",
            "pub fn add(a: i32, b: i32) -> i32 { todo!() }",
        )];
        t.reference = vec![
            f("src/lib.rs", "pub fn add(a: i32, b: i32) -> i32 { a + b }"),
            f("Cargo.toml", "[package]"),
        ];
        t.hidden_tests = vec![f("tests/t.rs", "use task::add;")];
        assert!(problems(&t, &[]).contains("generated dependency-free crate"));
        t.reference.pop();
        assert_eq!(problems(&t, &[]), "");
        t.starter = vec![f("src/other.rs", "x")];
        t.reference = vec![f("src/other.rs", "x")];
        assert!(problems(&t, &[]).contains("src/lib.rs"));

        let mut t = task();
        t.language = Language::TypeScript;
        t.hidden_tests = vec![f("add.test.ts", "x"), f("package.json", "{}")];
        assert!(problems(&t, &[]).contains("bun's built-in test runner"));
        let mut t = task();
        t.language = Language::Go;
        t.hidden_tests = vec![f("add_test.go", "x"), f("go.mod", "x")];
        assert!(problems(&t, &[]).contains("generated module"));
    }

    #[test]
    fn rubrics_are_checked_for_code_and_written_tasks() {
        let mut t = task();
        t.rubric = Some(Rubric { criteria: vec![] });
        assert!(problems(&t, &[]).contains("rubric: rubric needs at least one criterion"));
        let w = Task::Written(WrittenTask {
            prompt_markdown: "why?".into(),
            rubric: rubric(),
        });
        assert!(structure_problems(&w, &[]).is_empty());
        let mut r = rubric();
        r.criteria[0].essential = false;
        let w = Task::Written(WrittenTask {
            prompt_markdown: "why?".into(),
            rubric: r,
        });
        assert!(structure_problems(&w, &[]).join(" ").contains("essential"));
        let w = Task::Written(WrittenTask {
            prompt_markdown: " ".into(),
            rubric: rubric(),
        });
        assert!(
            structure_problems(&w, &[])
                .join(" ")
                .contains("prompt is empty")
        );
    }

    #[test]
    fn check_record_carries_the_details() {
        let rec = check_structure(&Task::Code(task()), &[]);
        assert!(rec.ok);
        assert_eq!(rec.check, CheckKind::Structure);
        let mut t = task();
        t.prompt_markdown.clear();
        let rec = check_structure(&Task::Code(t), &[]);
        assert!(!rec.ok);
        assert!(rec.detail.contains("prompt is empty"));
    }
}

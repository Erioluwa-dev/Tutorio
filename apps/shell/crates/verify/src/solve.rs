//! Prompts for the independent solver and parsing of its replies.

use contracts::{AgentKind, CodeTask, Language, Rubric, SourceFile, WrittenTask};

use crate::paths::check_relative_path;

fn language_name(l: Language) -> &'static str {
    match l {
        Language::Python => "Python (standard library only)",
        Language::TypeScript => "TypeScript (run with bun; no packages)",
        Language::JavaScript => "JavaScript (run with bun; no packages)",
        Language::Rust => {
            "Rust (a library crate named `task`; no dependencies; tests use `task::...`)"
        }
        Language::Go => "Go (module `task`; standard library only)",
    }
}

/// The prompt for solving a code task. It carries the public description and the starter files
/// and nothing else: never the reference solution, never the hidden tests.
pub fn code_solver_prompt(task: &CodeTask) -> String {
    let mut p = String::new();
    p.push_str("You are checking that a programming exercise is fair and solvable. Solve it using only the information below. You have no tools; reply with text only.\n\n");
    p.push_str(&format!(
        "## Language\n{}\n\n## Task\n{}\n\n## Starter files\n",
        language_name(task.language),
        task.prompt_markdown.trim()
    ));
    for f in &task.starter {
        p.push_str(&format!(
            "File: {}\n```\n{}\n```\n\n",
            f.path,
            f.content.trim_end_matches('\n')
        ));
    }
    p.push_str("## How to reply\n");
    p.push_str("Reply with the complete final content of every file you change or add, one fenced code block per file, each preceded by a line of the form `File: <path>` (relative path, exactly as above for existing files). Do not include test files: hidden tests will be run against your files. Give no explanation outside the blocks.\n");
    p
}

fn rubric_listing(r: &Rubric) -> String {
    r.criteria
        .iter()
        .map(|c| {
            format!(
                "- {} ({}): {}",
                c.id,
                if c.essential { "essential" } else { "optional" },
                c.description
            )
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// The prompt for reviewing a written task's rubric.
pub fn rubric_review_prompt(task: &WrittenTask) -> String {
    format!(
        "You are reviewing a written exercise before a learner sees it. Decide whether the rubric is answerable and unambiguous: could a learner who reads only the question be expected to satisfy every criterion, and would two careful graders agree on whether each criterion is met?\n\n## Question\n{}\n\n## Rubric\n{}\n\nReply with a single JSON object and nothing else: {{\"ok\": true or false, \"reason\": \"one or two sentences; if not ok, say which criterion is the problem and why\"}}\n",
        task.prompt_markdown.trim(),
        rubric_listing(&task.rubric)
    )
}

/// Extracts `File: <path>` + fenced-block pairs from a solver reply. Paths that are not safe
/// relative paths are dropped (and reported) rather than written. Later blocks for the same path
/// replace earlier ones.
pub fn parse_solution_files(reply: &str) -> (Vec<SourceFile>, Vec<String>) {
    let mut files: Vec<SourceFile> = Vec::new();
    let mut skipped = Vec::new();
    let mut lines = reply.lines().peekable();
    let mut pending: Option<String> = None;
    while let Some(line) = lines.next() {
        let t = line.trim();
        if let Some(rest) = file_header(t) {
            pending = Some(rest);
            continue;
        }
        let fence = t.chars().take_while(|c| *c == '`').count();
        if fence >= 3 {
            let mut body = String::new();
            for inner in lines.by_ref() {
                let it = inner.trim();
                if it.len() >= fence && it.chars().all(|c| c == '`') {
                    break;
                }
                body.push_str(inner);
                body.push('\n');
            }
            // A fence with no `File:` line before it is an example or commentary, not a file.
            if let Some(path) = pending.take() {
                match check_relative_path(&path) {
                    Ok(()) => match files.iter_mut().find(|f| f.path == path) {
                        Some(existing) => existing.content = body,
                        None => files.push(SourceFile {
                            path,
                            content: body,
                        }),
                    },
                    Err(e) => skipped.push(e),
                }
            }
        } else if !t.is_empty() {
            // Prose between a header and its block cancels the header.
            pending = None;
        }
    }
    (files, skipped)
}

fn file_header(line: &str) -> Option<String> {
    let line = line.trim_start_matches(['#', '*', '-', ' ']).trim_start();
    let rest = line.strip_prefix("File:")?;
    let path = rest.trim().trim_matches(|c| c == '`' || c == '*').trim();
    (!path.is_empty()).then(|| path.to_string())
}

/// The reviewer's verdict: the first JSON object in the reply, `{ok, reason}`.
pub fn parse_review(reply: &str) -> Result<(bool, String), String> {
    let (start, end) = match (reply.find('{'), reply.rfind('}')) {
        (Some(s), Some(e)) if e > s => (s, e),
        _ => return Err("the reviewer's reply had no JSON object".to_string()),
    };
    let v: serde_json::Value = serde_json::from_str(&reply[start..=end])
        .map_err(|e| format!("the reviewer's reply was not valid JSON: {e}"))?;
    let ok = v
        .get("ok")
        .and_then(serde_json::Value::as_bool)
        .ok_or("the reviewer's JSON has no boolean `ok`")?;
    let reason = v
        .get("reason")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    Ok((ok, reason))
}

/// Prefer a solver of a different family than the author; fall back to the author's own family
/// (a fresh, context-free session) when it is all there is. The flag says which happened.
pub fn pick_solver<T>(
    solvers: &[T],
    kind_of: impl Fn(&T) -> AgentKind,
    author: AgentKind,
) -> Option<(&T, bool)> {
    solvers
        .iter()
        .find(|s| kind_of(s) != author)
        .map(|s| (s, false))
        .or_else(|| solvers.first().map(|s| (s, true)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use contracts::RubricCriterion;

    fn task() -> CodeTask {
        CodeTask {
            language: Language::Python,
            prompt_markdown: "Write add(a, b).".into(),
            starter: vec![SourceFile {
                path: "add.py".into(),
                content: "def add(a, b):\n    pass\n".into(),
            }],
            reference: vec![SourceFile {
                path: "add.py".into(),
                content: "SECRET_REFERENCE_BODY".into(),
            }],
            hidden_tests: vec![SourceFile {
                path: "test_add.py".into(),
                content: "SECRET_HIDDEN_TEST".into(),
            }],
            rubric: None,
        }
    }

    #[test]
    fn solver_prompt_has_starter_and_prompt_but_no_secrets() {
        let p = code_solver_prompt(&task());
        assert!(p.contains("Write add(a, b)."));
        assert!(p.contains("File: add.py"));
        assert!(p.contains("def add(a, b):"));
        assert!(!p.contains("SECRET_REFERENCE_BODY"));
        assert!(!p.contains("SECRET_HIDDEN_TEST"));
        assert!(!p.contains("test_add.py"));
    }

    #[test]
    fn parses_file_blocks() {
        let reply = "Here you go.\n\nFile: add.py\n```python\ndef add(a, b):\n    return a + b\n```\n\n**File: `lib/util.py`**\n````\nx = \"```\"\n````\n";
        let (files, skipped) = parse_solution_files(reply);
        assert!(skipped.is_empty());
        assert_eq!(files.len(), 2);
        assert_eq!(files[0].path, "add.py");
        assert_eq!(files[0].content, "def add(a, b):\n    return a + b\n");
        assert_eq!(files[1].path, "lib/util.py");
        assert_eq!(files[1].content, "x = \"```\"\n");
    }

    #[test]
    fn ignores_blocks_without_header_and_drops_unsafe_paths() {
        let reply =
            "```python\nexample\n```\nFile: ../evil.py\n```\nx\n```\nFile: ok.py\n```\ny\n```\n";
        let (files, skipped) = parse_solution_files(reply);
        assert_eq!(
            files,
            vec![SourceFile {
                path: "ok.py".into(),
                content: "y\n".into()
            }]
        );
        assert_eq!(skipped.len(), 1);
        assert!(skipped[0].contains(".."));
    }

    #[test]
    fn later_block_for_a_path_wins_and_prose_cancels_a_header() {
        let reply = "File: a.py\n```\n1\n```\nFile: a.py\n```\n2\n```\nFile: b.py\nsome prose\n```\n3\n```\n";
        let (files, _) = parse_solution_files(reply);
        assert_eq!(
            files,
            vec![SourceFile {
                path: "a.py".into(),
                content: "2\n".into()
            }]
        );
    }

    #[test]
    fn empty_reply_has_no_files() {
        assert!(parse_solution_files("I cannot do that.").0.is_empty());
    }

    #[test]
    fn review_json_is_found_inside_prose_and_fences() {
        assert_eq!(
            parse_review("{\"ok\": true, \"reason\": \"clear\"}"),
            Ok((true, "clear".into()))
        );
        let wrapped =
            "Sure:\n```json\n{\"ok\": false, \"reason\": \"criterion b is vague\"}\n```\n";
        assert_eq!(
            parse_review(wrapped),
            Ok((false, "criterion b is vague".into()))
        );
        assert!(parse_review("no json").is_err());
        assert!(parse_review("{\"reason\": \"x\"}").is_err());
        assert!(parse_review("{not json}").is_err());
    }

    #[test]
    fn rubric_prompt_lists_criteria() {
        let w = WrittenTask {
            prompt_markdown: "Why?".into(),
            rubric: Rubric {
                criteria: vec![RubricCriterion {
                    id: "a".into(),
                    description: "names the cause".into(),
                    essential: true,
                }],
            },
        };
        let p = rubric_review_prompt(&w);
        assert!(p.contains("- a (essential): names the cause"));
        assert!(p.contains("\"ok\""));
    }

    #[test]
    fn prefers_a_different_family() {
        let kinds = [AgentKind::Claude, AgentKind::Codex];
        assert_eq!(
            pick_solver(&kinds, |k| *k, AgentKind::Claude),
            Some((&AgentKind::Codex, false))
        );
        assert_eq!(
            pick_solver(&kinds[..1], |k| *k, AgentKind::Claude),
            Some((&AgentKind::Claude, true))
        );
        assert_eq!(pick_solver(&kinds[..0], |k| *k, AgentKind::Claude), None);
    }
}

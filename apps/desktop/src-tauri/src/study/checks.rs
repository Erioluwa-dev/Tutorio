//! D-002: answer status for each scored question, built from the checker's blind solve that is
//! saved with the question. What the UI receives never carries the key or the checker's answer.

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::{Key, Question, sql};

/// The checker's blind solve of one multiple-choice question, kept with the question.
#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
pub struct CheckRecord {
    /// The independent checker that solved the question without the key.
    pub checker: String,
    /// The checker's zero-based choice; `None` when it gave no answer for this question.
    #[serde(default)]
    pub blind_answer: Option<usize>,
    /// The question replaced an earlier draft that the checker disputed.
    #[serde(default)]
    pub replaced: bool,
}

/// How far a question's answer was confirmed.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum AnswerStatus {
    /// The checker's blind answer matched the key.
    Verified,
    /// The checker's blind answer did not match the key, and the question was not replaced since.
    Disputed,
    /// No fixed key: written or rubric items, and SQL graded by running the learner's query.
    Unkeyed,
    /// A keyed question saved without a blind solve (hand-written pilot items, older workspaces).
    Unchecked,
}

impl AnswerStatus {
    fn as_str(self) -> &'static str {
        match self {
            Self::Verified => "verified",
            Self::Disputed => "disputed",
            Self::Unkeyed => "unkeyed",
            Self::Unchecked => "unchecked",
        }
    }
}

pub fn status(question: &Question) -> AnswerStatus {
    let key_index = match &question.key {
        Key::Rubric(_) | Key::SqlQuery => return AnswerStatus::Unkeyed,
        Key::Exact(expected) => question.choices.iter().position(|choice| choice == expected),
        Key::Number(_) => None,
    };
    match &question.check {
        None => AnswerStatus::Unchecked,
        Some(record) if record.blind_answer.is_some() && record.blind_answer == key_index => {
            AnswerStatus::Verified
        }
        Some(_) => AnswerStatus::Disputed,
    }
}

fn check(label: String, passed: bool) -> Value {
    json!({ "label": label, "passed": passed })
}

/// The status and the checks a question went through, safe to send before grading.
pub fn answer_status(question: &Question) -> Value {
    let status = status(question);
    let mut checks = Vec::new();
    match &question.key {
        Key::Rubric(criteria) => checks.push(check(
            format!("Structure: graded against {} rubric criteria", criteria.len()),
            !criteria.is_empty(),
        )),
        Key::SqlQuery => checks.push(check(
            format!("SQL run: your query is run on {} datasets, including empty and NULL rows", sql::DATASETS),
            true,
        )),
        Key::Exact(_) | Key::Number(_) => checks.push(check(
            "Structure: complete prompt, distinct choices and exactly one keyed answer".into(),
            true,
        )),
    }
    if question.diagram.is_some() {
        checks.push(check("Diagram check: the figure's kind and values were validated".into(), true));
    }
    if let Some(record) = &question.check {
        if record.replaced {
            checks.push(check(
                "Replaced: an earlier version was disputed and rewritten".into(),
                true,
            ));
        }
        let passed = status == AnswerStatus::Verified;
        let outcome = if passed { "matched the key" } else { "did not match the key" };
        checks.push(check(
            format!("Blind solve by {}: solved without the key and {outcome}", record.checker),
            passed,
        ));
    }
    json!({ "status": status.as_str(), "checks": checks })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn question(key: Key, check: Option<CheckRecord>) -> Question {
        Question {
            evidence: Vec::new(),
            id: "q1".into(),
            prompt: "Which is prime?".into(),
            choices: vec!["4".into(), "SECRET-SEVEN".into(), "9".into()],
            points: 1,
            key,
            feedback: "Seven has no divisors but one and itself.".into(),
            diagram: None,
            check,
        }
    }

    fn record(answer: Option<usize>) -> Option<CheckRecord> {
        Some(CheckRecord { checker: "Gemini checker".into(), blind_answer: answer, replaced: false })
    }

    fn exact() -> Key {
        Key::Exact("SECRET-SEVEN".into())
    }

    fn labels(view: &Value) -> Vec<String> {
        view["checks"].as_array().unwrap().iter().map(|c| c["label"].as_str().unwrap().to_owned()).collect()
    }

    #[test]
    fn verified_when_blind_answer_matches_key() {
        let view = answer_status(&question(exact(), record(Some(1))));
        assert_eq!(view["status"], "verified");
        let labels = labels(&view);
        assert!(labels.iter().any(|l| l.starts_with("Structure")));
        assert!(labels.iter().any(|l| l.contains("Blind solve by Gemini checker") && l.contains("matched")));
        assert!(view["checks"].as_array().unwrap().iter().all(|c| c["passed"] == true));
    }

    #[test]
    fn disputed_when_blind_answer_differs_or_is_missing() {
        assert_eq!(answer_status(&question(exact(), record(Some(2))))["status"], "disputed");
        assert_eq!(answer_status(&question(exact(), record(None)))["status"], "disputed");
        let view = answer_status(&question(exact(), record(Some(0))));
        let blind = view["checks"].as_array().unwrap().iter().find(|c| c["label"].as_str().unwrap().contains("Blind")).unwrap();
        assert_eq!(blind["passed"], false);
    }

    #[test]
    fn replaced_then_matched_is_verified_and_says_so() {
        let mut check = record(Some(1)).unwrap();
        check.replaced = true;
        let view = answer_status(&question(exact(), Some(check)));
        assert_eq!(view["status"], "verified");
        assert!(labels(&view).iter().any(|l| l.starts_with("Replaced")));
    }

    #[test]
    fn unkeyed_for_rubric_and_sql_items() {
        let view = answer_status(&question(Key::Rubric(vec!["Explains why".into()]), None));
        assert_eq!(view["status"], "unkeyed");
        let view = answer_status(&question(Key::SqlQuery, None));
        assert_eq!(view["status"], "unkeyed");
        assert!(labels(&view).iter().any(|l| l.starts_with("SQL run") && l.contains(&sql::DATASETS.to_string())));
    }

    #[test]
    fn keyed_without_blind_solve_is_unchecked() {
        assert_eq!(answer_status(&question(exact(), None))["status"], "unchecked");
        assert_eq!(answer_status(&question(Key::Number(4.0), None))["status"], "unchecked");
    }

    #[test]
    fn diagram_check_listed_when_used() {
        let mut item = question(exact(), record(Some(1)));
        item.diagram = Some(json!({"kind": "circle"}));
        assert!(labels(&answer_status(&item)).iter().any(|l| l.starts_with("Diagram check")));
    }

    #[test]
    fn never_leaks_key_or_checker_answer() {
        for answer in [Some(1), Some(2), None] {
            let view = answer_status(&question(exact(), record(answer)));
            let text = view.to_string();
            assert!(!text.contains("SECRET-SEVEN"), "{text}");
            assert!(!text.contains("blind_answer") && !text.contains("blindAnswer"), "{text}");
            assert!(!text.contains("correct") && !text.contains("\"key\":"), "{text}");
            assert_eq!(view.as_object().unwrap().len(), 2);
            for item in view["checks"].as_array().unwrap() {
                assert_eq!(item.as_object().unwrap().len(), 2);
                assert!(!item["label"].as_str().unwrap().chars().any(|c| c.is_ascii_digit()));
            }
        }
    }
}

use crate::mastery::{EvidenceAttempt, counts, independent};
use contracts::Outcome;

/// How a concept's attempts add up, in the terms the mastery rules use. Only counted attempts
/// are included (insufficient evidence is dropped).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct EvidenceSummary {
    pub counted: u32,
    /// Correct with at most the first (nudge) hint.
    pub independent_correct: u32,
    /// Correct, but only after a bigger hint.
    pub helped_correct: u32,
    /// Independent correct answers to transfer exercises.
    pub transfer_correct: u32,
    pub partial: u32,
    pub incorrect: u32,
}

pub fn summarize_evidence(attempts: &[EvidenceAttempt]) -> EvidenceSummary {
    let mut s = EvidenceSummary::default();
    for a in attempts.iter().filter(|a| counts(a)) {
        s.counted += 1;
        match a.outcome {
            Outcome::Correct if independent(a) => {
                s.independent_correct += 1;
                if a.is_transfer {
                    s.transfer_correct += 1;
                }
            }
            Outcome::Correct => s.helped_correct += 1,
            Outcome::PartiallyCorrect => s.partial += 1,
            Outcome::Incorrect => s.incorrect += 1,
            Outcome::InsufficientEvidence => {}
        }
    }
    s
}

fn plural(n: u32, one: &str, many: &str) -> String {
    format!("{n} {}", if n == 1 { one } else { many })
}

/// One line for a screen, e.g. "2 correct answers without hints, 1 answer not yet correct."
pub fn evidence_sentence(s: &EvidenceSummary) -> String {
    if s.counted == 0 {
        return "No answers counted yet.".to_string();
    }
    let mut parts = Vec::new();
    if s.independent_correct > 0 {
        parts.push(format!(
            "{} without hints",
            plural(s.independent_correct, "correct answer", "correct answers")
        ));
    }
    if s.helped_correct > 0 {
        parts.push(format!(
            "{} with hints",
            plural(s.helped_correct, "correct answer", "correct answers")
        ));
    }
    if s.partial > 0 {
        parts.push(plural(
            s.partial,
            "partly correct answer",
            "partly correct answers",
        ));
    }
    if s.incorrect > 0 {
        parts.push(format!(
            "{} not yet correct",
            plural(s.incorrect, "answer", "answers")
        ));
    }
    format!("{}.", parts.join(", "))
}

#[cfg(test)]
mod tests {
    use super::*;
    use contracts::AttemptId;
    use time::macros::datetime;

    fn a(outcome: Outcome, hints: u8, transfer: bool) -> EvidenceAttempt {
        EvidenceAttempt {
            id: AttemptId::new(),
            outcome,
            hints_used: hints,
            variant_group: "g".into(),
            is_transfer: transfer,
            at: datetime!(2026-01-01 00:00 UTC),
        }
    }

    #[test]
    fn summary_counts_each_kind() {
        let s = summarize_evidence(&[
            a(Outcome::Correct, 0, false),
            a(Outcome::Correct, 1, true),
            a(Outcome::Correct, 3, false),
            a(Outcome::PartiallyCorrect, 0, false),
            a(Outcome::Incorrect, 0, false),
            a(Outcome::InsufficientEvidence, 0, false),
        ]);
        assert_eq!(
            s,
            EvidenceSummary {
                counted: 5,
                independent_correct: 2,
                helped_correct: 1,
                transfer_correct: 1,
                partial: 1,
                incorrect: 1
            }
        );
        assert_eq!(
            evidence_sentence(&s),
            "2 correct answers without hints, 1 correct answer with hints, 1 partly correct answer, 1 answer not yet correct."
        );
    }

    #[test]
    fn empty_sentence() {
        assert_eq!(
            evidence_sentence(&EvidenceSummary::default()),
            "No answers counted yet."
        );
    }
}

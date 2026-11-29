use std::collections::HashSet;

use contracts::{CriterionVerdict, GradingMode, Outcome, Rubric, RubricJudgement, TestRun};

/// Below this the grading agent says it is not sure, so the answer is recorded but does not
/// move mastery (D-4).
pub const MIN_CONFIDENCE: f32 = 0.6;

/// Structural problems in a rubric; empty when it is usable.
pub fn rubric_problems(rubric: &Rubric) -> Vec<String> {
    let mut problems = Vec::new();
    if rubric.criteria.is_empty() {
        problems.push("rubric needs at least one criterion".to_string());
    }
    let mut seen = HashSet::new();
    for c in &rubric.criteria {
        if c.id.trim().is_empty() {
            problems.push("criterion ids must not be empty".to_string());
        } else if !seen.insert(c.id.as_str()) {
            problems.push(format!("criterion id `{}` is used more than once", c.id));
        }
        if c.description.trim().is_empty() {
            problems.push(format!("criterion `{}` has no description", c.id));
        }
    }
    if !rubric.criteria.is_empty() && !rubric.criteria.iter().any(|c| c.essential) {
        problems.push("rubric needs at least one essential criterion".to_string());
    }
    problems
}

/// Turns an agent's per-criterion verdicts into an outcome (mirrors `gradeFromRubric`).
///
/// - A judgement that skips a criterion, or has confidence below `MIN_CONFIDENCE` (or is not a
///   number), is `InsufficientEvidence`.
/// - Every criterion met and no stated misconception: `Correct`.
/// - An essential criterion not met: `Incorrect` (essential criteria are required for any credit).
/// - Otherwise points (met = 1, partly met = 0.5 in learning mode, 0 in exam mode) must reach
///   half the criteria, rounded up, for `PartiallyCorrect`; below that, `Incorrect`.
/// - A stated misconception caps learning at `PartiallyCorrect` and forfeits credit in exam mode.
/// - Exam mode is stricter: a partly met criterion earns nothing, and an essential criterion must
///   be fully met.
pub fn grade_from_rubric(
    rubric: &Rubric,
    judgement: &RubricJudgement,
    mode: GradingMode,
) -> Outcome {
    // `is_nan` first: NaN compares false both ways and must not pass as confident.
    if judgement.confidence.is_nan() || judgement.confidence < MIN_CONFIDENCE {
        return Outcome::InsufficientEvidence;
    }
    if rubric.criteria.is_empty() {
        return Outcome::InsufficientEvidence;
    }
    let mut points = 0.0f32;
    let mut all_met = true;
    let mut essential_failed = false;
    for c in &rubric.criteria {
        let Some(j) = judgement.judgements.iter().find(|j| j.criterion == c.id) else {
            // A judgement that skips a criterion cannot be trusted to grade the answer.
            return Outcome::InsufficientEvidence;
        };
        match j.verdict {
            CriterionVerdict::Met => points += 1.0,
            CriterionVerdict::PartlyMet => {
                all_met = false;
                match mode {
                    GradingMode::Learning => points += 0.5,
                    GradingMode::Exam => essential_failed |= c.essential,
                }
            }
            CriterionVerdict::NotMet => {
                all_met = false;
                essential_failed |= c.essential;
            }
        }
    }
    let has_misconception = judgement
        .misconception
        .as_deref()
        .is_some_and(|m| !m.trim().is_empty());
    if all_met && !has_misconception {
        return Outcome::Correct;
    }
    if essential_failed || (mode == GradingMode::Exam && has_misconception) {
        return Outcome::Incorrect;
    }
    let partial_min = (rubric.criteria.len() as f32 / 2.0).ceil();
    if points >= partial_min {
        Outcome::PartiallyCorrect
    } else {
        Outcome::Incorrect
    }
}

/// Grade for a code task. Tests decide first: any failing test, or a timeout, is `Incorrect`
/// whatever the rubric says. With every test passing, a rubric (if the task has one) decides
/// between `Correct` and `PartiallyCorrect`; the code works, so the rubric alone cannot make
/// the answer `Incorrect`.
pub fn grade_code(
    tests: &TestRun,
    rubric: Option<&Rubric>,
    judgement: Option<&RubricJudgement>,
    mode: GradingMode,
) -> Outcome {
    if tests.timed_out || tests.failed > 0 {
        return Outcome::Incorrect;
    }
    if tests.passed == 0 {
        // Nothing ran, so nothing was shown to work.
        return Outcome::InsufficientEvidence;
    }
    let Some(rubric) = rubric else {
        return Outcome::Correct;
    };
    let Some(judgement) = judgement else {
        return Outcome::InsufficientEvidence;
    };
    match grade_from_rubric(rubric, judgement, mode) {
        Outcome::Correct => Outcome::Correct,
        Outcome::InsufficientEvidence => Outcome::InsufficientEvidence,
        Outcome::PartiallyCorrect | Outcome::Incorrect => Outcome::PartiallyCorrect,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use contracts::{CriterionJudgement, RubricCriterion};

    fn rubric() -> Rubric {
        Rubric {
            criteria: vec![
                RubricCriterion {
                    id: "a".into(),
                    description: "first".into(),
                    essential: true,
                },
                RubricCriterion {
                    id: "b".into(),
                    description: "second".into(),
                    essential: false,
                },
                RubricCriterion {
                    id: "c".into(),
                    description: "third".into(),
                    essential: false,
                },
            ],
        }
    }

    fn judge(
        a: CriterionVerdict,
        b: CriterionVerdict,
        c: CriterionVerdict,
        mis: Option<&str>,
    ) -> RubricJudgement {
        RubricJudgement {
            judgements: [("a", a), ("b", b), ("c", c)]
                .into_iter()
                .map(|(id, verdict)| CriterionJudgement {
                    criterion: id.into(),
                    verdict,
                    evidence: "seen".into(),
                })
                .collect(),
            confidence: 0.9,
            feedback_markdown: String::new(),
            misconception: mis.map(String::from),
        }
    }

    use CriterionVerdict::*;
    use GradingMode::*;

    #[test]
    fn all_met_is_correct_in_both_modes() {
        for mode in [Learning, Exam] {
            assert_eq!(
                grade_from_rubric(&rubric(), &judge(Met, Met, Met, None), mode),
                Outcome::Correct
            );
        }
    }

    #[test]
    fn partial_needs_half_the_criteria() {
        assert_eq!(
            grade_from_rubric(&rubric(), &judge(Met, Met, NotMet, None), Learning),
            Outcome::PartiallyCorrect
        );
        assert_eq!(
            grade_from_rubric(&rubric(), &judge(Met, NotMet, NotMet, None), Learning),
            Outcome::Incorrect
        );
    }

    #[test]
    fn essential_not_met_is_incorrect_even_with_many_points() {
        assert_eq!(
            grade_from_rubric(&rubric(), &judge(NotMet, Met, Met, None), Learning),
            Outcome::Incorrect
        );
    }

    #[test]
    fn learning_counts_partly_met_as_half_and_exam_as_nothing() {
        let j = judge(Met, PartlyMet, PartlyMet, None);
        assert_eq!(
            grade_from_rubric(&rubric(), &j, Learning),
            Outcome::PartiallyCorrect
        );
        assert_eq!(grade_from_rubric(&rubric(), &j, Exam), Outcome::Incorrect);
        // Partly met is never full credit.
        assert_eq!(
            grade_from_rubric(&rubric(), &judge(Met, Met, PartlyMet, None), Learning),
            Outcome::PartiallyCorrect
        );
    }

    #[test]
    fn exam_needs_essential_fully_met() {
        let j = judge(PartlyMet, Met, Met, None);
        assert_eq!(
            grade_from_rubric(&rubric(), &j, Learning),
            Outcome::PartiallyCorrect
        );
        assert_eq!(grade_from_rubric(&rubric(), &j, Exam), Outcome::Incorrect);
    }

    #[test]
    fn stated_misconception_caps_learning_and_fails_exam() {
        let j = judge(Met, Met, Met, Some("confuses ref and copy"));
        assert_eq!(
            grade_from_rubric(&rubric(), &j, Learning),
            Outcome::PartiallyCorrect
        );
        assert_eq!(grade_from_rubric(&rubric(), &j, Exam), Outcome::Incorrect);
        // A blank misconception is not a misconception.
        let j = judge(Met, Met, Met, Some("  "));
        assert_eq!(grade_from_rubric(&rubric(), &j, Learning), Outcome::Correct);
    }

    #[test]
    fn skipped_criterion_or_low_confidence_is_insufficient() {
        let mut j = judge(Met, Met, Met, None);
        j.judgements.pop();
        assert_eq!(
            grade_from_rubric(&rubric(), &j, Learning),
            Outcome::InsufficientEvidence
        );

        let mut j = judge(Met, Met, Met, None);
        j.confidence = 0.59;
        assert_eq!(
            grade_from_rubric(&rubric(), &j, Learning),
            Outcome::InsufficientEvidence
        );
        j.confidence = f32::NAN;
        assert_eq!(
            grade_from_rubric(&rubric(), &j, Learning),
            Outcome::InsufficientEvidence
        );
        j.confidence = 0.6;
        assert_eq!(grade_from_rubric(&rubric(), &j, Learning), Outcome::Correct);
    }

    #[test]
    fn unknown_criterion_ids_are_ignored() {
        let mut j = judge(Met, Met, Met, None);
        j.judgements.push(CriterionJudgement {
            criterion: "zzz".into(),
            verdict: NotMet,
            evidence: String::new(),
        });
        assert_eq!(grade_from_rubric(&rubric(), &j, Learning), Outcome::Correct);
    }

    #[test]
    fn rubric_problems_catch_malformed_rubrics() {
        assert!(rubric_problems(&rubric()).is_empty());
        assert!(!rubric_problems(&Rubric { criteria: vec![] }).is_empty());
        let mut r = rubric();
        r.criteria[1].id = "a".into();
        assert!(
            rubric_problems(&r)
                .iter()
                .any(|p| p.contains("more than once"))
        );
        let mut r = rubric();
        r.criteria[0].essential = false;
        assert!(rubric_problems(&r).iter().any(|p| p.contains("essential")));
        let mut r = rubric();
        r.criteria[2].description = " ".into();
        assert!(
            rubric_problems(&r)
                .iter()
                .any(|p| p.contains("no description"))
        );
    }

    fn run(passed: u32, failed: u32, timed_out: bool) -> TestRun {
        TestRun {
            passed,
            failed,
            timed_out,
            output: String::new(),
        }
    }

    #[test]
    fn failing_tests_are_incorrect_regardless_of_rubric() {
        let j = judge(Met, Met, Met, None);
        assert_eq!(
            grade_code(&run(3, 1, false), Some(&rubric()), Some(&j), Learning),
            Outcome::Incorrect
        );
        assert_eq!(
            grade_code(&run(3, 0, true), None, None, Learning),
            Outcome::Incorrect
        );
    }

    #[test]
    fn passing_tests_without_rubric_are_correct() {
        assert_eq!(
            grade_code(&run(3, 0, false), None, None, Learning),
            Outcome::Correct
        );
    }

    #[test]
    fn passing_tests_let_the_rubric_decide_correct_or_partial() {
        let r = rubric();
        assert_eq!(
            grade_code(
                &run(3, 0, false),
                Some(&r),
                Some(&judge(Met, Met, Met, None)),
                Learning
            ),
            Outcome::Correct
        );
        assert_eq!(
            grade_code(
                &run(3, 0, false),
                Some(&r),
                Some(&judge(NotMet, NotMet, NotMet, None)),
                Learning
            ),
            Outcome::PartiallyCorrect
        );
        assert_eq!(
            grade_code(&run(3, 0, false), Some(&r), None, Learning),
            Outcome::InsufficientEvidence
        );
        let mut low = judge(Met, Met, Met, None);
        low.confidence = 0.1;
        assert_eq!(
            grade_code(&run(3, 0, false), Some(&r), Some(&low), Learning),
            Outcome::InsufficientEvidence
        );
    }

    #[test]
    fn no_tests_ran_is_insufficient() {
        assert_eq!(
            grade_code(&run(0, 0, false), None, None, Learning),
            Outcome::InsufficientEvidence
        );
    }
}

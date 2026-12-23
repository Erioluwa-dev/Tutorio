//! Exam readiness for a Dev Mode course: the Rust port of the web's P-001 rule
//! (`packages/core/src/readiness.ts`). Mastery is scored per state and weighted per concept
//! (equal weights when there is none); days left only decide whether a score is shown.

use contracts::{ConceptId, MasteryState};
use serde::Serialize;
use time::Date;

pub struct ReadinessConcept {
    /// `None` for a course topic that has no study guide yet.
    pub concept_id: Option<ConceptId>,
    pub name: String,
    /// Past-paper weight; Dev Mode has none, so callers pass equal weights.
    pub weight: f64,
    /// Mastery state; it already counts only independent (unassisted) evidence.
    pub state: MasteryState,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadinessBoost {
    pub concept_id: Option<ConceptId>,
    pub name: String,
    /// Percentage points gained by moving this concept up one state.
    pub gain: u32,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum ExamReadiness {
    NoExam,
    ExamPassed,
    #[serde(rename_all = "camelCase")]
    Ready {
        percent: u32,
        days_left: i64,
        boost: Option<ReadinessBoost>,
    },
}

fn score(state: MasteryState) -> f64 {
    match state {
        MasteryState::Unknown | MasteryState::Introduced | MasteryState::Regressed => 0.0,
        MasteryState::Developing => 0.5,
        MasteryState::Proficient => 0.8,
        MasteryState::Mastered => 1.0,
    }
}

/// The next state that scores higher: anything not yet DEVELOPING moves to DEVELOPING.
fn next_score(state: MasteryState) -> f64 {
    match state {
        MasteryState::Unknown | MasteryState::Introduced | MasteryState::Regressed => {
            score(MasteryState::Developing)
        }
        MasteryState::Developing => score(MasteryState::Proficient),
        MasteryState::Proficient | MasteryState::Mastered => score(MasteryState::Mastered),
    }
}

fn whole_percent(share: f64) -> u32 {
    // Shares are within 0..=1, so the rounded value fits.
    (share * 100.0).round().clamp(0.0, 100.0) as u32
}

/// Readiness for the course's exam on `exam`, seen on `today`. No exam date gives no score;
/// the exam day itself still counts (0 days left).
pub fn exam_readiness(
    exam: Option<Date>,
    concepts: &[ReadinessConcept],
    today: Date,
) -> ExamReadiness {
    let Some(exam) = exam else {
        return ExamReadiness::NoExam;
    };
    let days_left = (exam - today).whole_days();
    if days_left < 0 {
        return ExamReadiness::ExamPassed;
    }
    let total: f64 = concepts.iter().map(|c| c.weight.max(0.0)).sum();
    let share = |concept: &ReadinessConcept| {
        if total > 0.0 {
            concept.weight.max(0.0) / total
        } else {
            1.0 / concepts.len() as f64
        }
    };
    let mut ready = 0.0;
    let mut best_gain = 0.0;
    let mut boost = None;
    for concept in concepts {
        let part = share(concept);
        ready += part * score(concept.state);
        let gain = part * (next_score(concept.state) - score(concept.state));
        if gain > best_gain + 1e-9 {
            best_gain = gain;
            boost = Some(ReadinessBoost {
                concept_id: concept.concept_id,
                name: concept.name.clone(),
                gain: whole_percent(gain),
            });
        }
    }
    ExamReadiness::Ready { percent: whole_percent(ready), days_left, boost }
}

/// "You're 62% ready for MTH101", or `None` when there is no upcoming exam.
pub fn readiness_line(course: &str, readiness: &ExamReadiness) -> Option<String> {
    match readiness {
        ExamReadiness::Ready { percent, .. } => Some(format!("You're {percent}% ready for {course}")),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use time::macros::date;

    const TODAY: Date = date!(2026 - 01 - 01);
    const EXAM: Date = date!(2026 - 01 - 10);

    fn id(n: u128) -> ConceptId {
        serde_json::from_value(serde_json::json!(format!("00000000-0000-4000-8000-{n:012}")))
            .expect("concept id")
    }

    fn concept(n: u128, name: &str, weight: f64, state: MasteryState) -> ReadinessConcept {
        ReadinessConcept { concept_id: Some(id(n)), name: name.into(), weight, state }
    }

    fn boost(n: u128, name: &str, gain: u32) -> Option<ReadinessBoost> {
        Some(ReadinessBoost { concept_id: Some(id(n)), name: name.into(), gain })
    }

    #[test]
    fn gives_no_score_without_an_exam_date() {
        let concepts = [concept(1, "A", 1.0, MasteryState::Mastered)];
        assert_eq!(exam_readiness(None, &concepts, TODAY), ExamReadiness::NoExam);
    }

    #[test]
    fn gives_no_score_once_the_exam_has_passed() {
        let concepts = [concept(1, "A", 1.0, MasteryState::Mastered)];
        assert_eq!(
            exam_readiness(Some(date!(2025 - 12 - 31)), &concepts, TODAY),
            ExamReadiness::ExamPassed
        );
    }

    #[test]
    fn is_zero_with_no_mastery_yet_and_boosts_the_heaviest_concept() {
        let concepts = [
            concept(1, "Small", 0.2, MasteryState::Unknown),
            concept(2, "Big", 0.8, MasteryState::Introduced),
        ];
        assert_eq!(
            exam_readiness(Some(EXAM), &concepts, TODAY),
            ExamReadiness::Ready { percent: 0, days_left: 9, boost: boost(2, "Big", 40) }
        );
    }

    #[test]
    fn weights_developing_proficient_and_mastered() {
        let concepts = [
            concept(1, "Dev", 0.5, MasteryState::Developing),
            concept(2, "Prof", 0.3, MasteryState::Proficient),
            concept(3, "Mast", 0.2, MasteryState::Mastered),
        ];
        // 0.5*0.5 + 0.3*0.8 + 0.2*1 = 0.69; Dev gains 0.5*0.3 = 15 points, Prof 0.3*0.2 = 6.
        assert_eq!(
            exam_readiness(Some(EXAM), &concepts, TODAY),
            ExamReadiness::Ready { percent: 69, days_left: 9, boost: boost(1, "Dev", 15) }
        );
    }

    #[test]
    fn days_left_do_not_change_the_percentage() {
        let concepts = [concept(1, "A", 1.0, MasteryState::Proficient)];
        for exam in [date!(2026 - 01 - 02), date!(2026 - 03 - 02)] {
            let ExamReadiness::Ready { percent, .. } = exam_readiness(Some(exam), &concepts, TODAY)
            else {
                panic!("expected a score");
            };
            assert_eq!(percent, 80);
        }
    }

    #[test]
    fn counts_the_exam_day_itself() {
        let concepts = [concept(1, "A", 1.0, MasteryState::Mastered)];
        assert_eq!(
            exam_readiness(Some(TODAY), &concepts, TODAY),
            ExamReadiness::Ready { percent: 100, days_left: 0, boost: None }
        );
    }

    #[test]
    fn treats_regressed_as_not_ready_and_weights_equally_without_weights() {
        let concepts = [
            concept(1, "Reg", 0.0, MasteryState::Regressed),
            concept(2, "Mast", 0.0, MasteryState::Mastered),
        ];
        assert_eq!(
            exam_readiness(Some(EXAM), &concepts, TODAY),
            ExamReadiness::Ready { percent: 50, days_left: 9, boost: boost(1, "Reg", 25) }
        );
    }

    #[test]
    fn has_no_boost_when_everything_is_mastered_or_there_are_no_concepts() {
        let concepts = [concept(1, "M", 1.0, MasteryState::Mastered)];
        assert_eq!(
            exam_readiness(Some(EXAM), &concepts, TODAY),
            ExamReadiness::Ready { percent: 100, days_left: 9, boost: None }
        );
        assert_eq!(
            exam_readiness(Some(EXAM), &[], TODAY),
            ExamReadiness::Ready { percent: 0, days_left: 9, boost: None }
        );
    }

    #[test]
    fn says_how_ready_the_learner_is_and_nothing_without_a_live_exam() {
        let ready = ExamReadiness::Ready { percent: 62, days_left: 3, boost: None };
        assert_eq!(readiness_line("MTH101", &ready).as_deref(), Some("You're 62% ready for MTH101"));
        assert_eq!(readiness_line("MTH101", &ExamReadiness::NoExam), None);
        assert_eq!(readiness_line("MTH101", &ExamReadiness::ExamPassed), None);
    }

    #[test]
    fn serializes_for_the_ui() {
        let ready = ExamReadiness::Ready { percent: 62, days_left: 3, boost: boost(1, "Limits", 15) };
        let value = serde_json::to_value(&ready).expect("json");
        assert_eq!(value["status"], "ready");
        assert_eq!(value["daysLeft"], 3);
        assert_eq!(value["boost"]["name"], "Limits");
        assert_eq!(value["boost"]["gain"], 15);
        assert_eq!(serde_json::to_value(ExamReadiness::NoExam).expect("json")["status"], "no_exam");
    }
}

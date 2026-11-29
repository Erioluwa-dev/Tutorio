use std::collections::{HashMap, HashSet};

use contracts::{ConceptId, ConceptState, Course, MasteryState, NextAction, Outcome};
use time::OffsetDateTime;

/// Share of exam points needed to pass. Correct earns full points, partly correct half.
pub const EXAM_PASS_FRACTION: f64 = 0.7;

/// What the next-action policy needs to know about one concept.
#[derive(Clone, Debug, PartialEq)]
pub struct ConceptInput {
    pub state: ConceptState,
    /// A lesson has been written for the concept.
    pub lesson_seen: bool,
    /// At least one independent correct answer to a transfer exercise.
    pub transfer_correct: bool,
    /// Open misconceptions no re-teach lesson has addressed yet. A re-teach lesson that is
    /// written (but whose misconception the agent has not yet resolved) must not be requested
    /// again, so those are left out here.
    pub unaddressed_misconceptions: Vec<String>,
}

/// Concept ids in dependency order: every concept comes after its prerequisites. Ties keep the
/// course's own order, so the result is stable. Unknown prerequisite ids are ignored; a cycle
/// (which `verify::check_outline` rejects) falls back to listed order for what remains.
pub fn topological_order(course: &Course) -> Vec<ConceptId> {
    let known: HashSet<ConceptId> = course.concepts.iter().map(|c| c.id).collect();
    let mut placed: HashSet<ConceptId> = HashSet::new();
    let mut order = Vec::with_capacity(course.concepts.len());
    while order.len() < course.concepts.len() {
        let next = course.concepts.iter().find(|c| {
            !placed.contains(&c.id)
                && c.prerequisites
                    .iter()
                    .all(|p| placed.contains(p) || !known.contains(p))
        });
        match next {
            Some(c) => {
                placed.insert(c.id);
                order.push(c.id);
            }
            None => {
                // Cycle: append the rest in listed order rather than loop forever.
                for c in &course.concepts {
                    if placed.insert(c.id) {
                        order.push(c.id);
                    }
                }
            }
        }
    }
    order
}

fn needs_work(state: MasteryState) -> bool {
    !matches!(state, MasteryState::Proficient | MasteryState::Mastered)
}

/// What the concept itself needs next, or `None` when it is at least PROFICIENT with a lesson
/// seen and nothing open.
fn concept_need(id: ConceptId, input: Option<&ConceptInput>) -> Option<NextAction> {
    let Some(input) = input else {
        return Some(NextAction::Teach { concept: id });
    };
    if !input.lesson_seen {
        return Some(NextAction::Teach { concept: id });
    }
    if let Some(m) = input.unaddressed_misconceptions.first() {
        return Some(NextAction::Reteach {
            concept: id,
            misconception: m.clone(),
        });
    }
    match input.state.state {
        MasteryState::Unknown | MasteryState::Introduced | MasteryState::Regressed => {
            Some(NextAction::Practice { concept: id })
        }
        // First independent answer is in; proficiency also needs a transfer answer.
        MasteryState::Developing if !input.transfer_correct => {
            Some(NextAction::Transfer { concept: id })
        }
        MasteryState::Developing => Some(NextAction::Practice { concept: id }),
        MasteryState::Proficient | MasteryState::Mastered => None,
    }
}

/// The policy (port of `recommendNextAction`, extended for lessons, misconceptions and exams).
///
/// Walks concepts in prerequisite order and returns the first thing the learner needs:
/// teach (no lesson yet), reteach (open misconception), practice until there is a correct
/// answer, transfer before proficient. Due reviews of concepts already learned come before new
/// material. When every concept is at least PROFICIENT: review if due, else the exam if none
/// has been passed, else `Complete`.
pub fn next_action(
    course: &Course,
    inputs: &HashMap<ConceptId, ConceptInput>,
    exam_passed: bool,
    now: OffsetDateTime,
) -> NextAction {
    let order = topological_order(course);

    let first_need = order
        .iter()
        .enumerate()
        .find_map(|(i, id)| concept_need(*id, inputs.get(id)).map(|a| (i, a)));

    // Reviews of earlier, already-learned concepts come before new material.
    let review_limit = first_need.as_ref().map_or(order.len(), |(i, _)| *i);
    let due_review = order[..review_limit]
        .iter()
        .filter_map(|id| {
            let s = &inputs.get(id)?.state;
            let due = s.next_review_at?;
            (!needs_work(s.state) && due <= now).then_some((due, *id))
        })
        .min_by_key(|(due, _)| *due);
    if let Some((_, concept)) = due_review {
        return NextAction::Review { concept };
    }

    if let Some((_, action)) = first_need {
        return action;
    }

    if !order.is_empty() && !exam_passed {
        return NextAction::Exam { course: course.id };
    }
    NextAction::Complete
}

/// Whether an exam is passed, from `(points, latest outcome)` per item. Items not graded yet
/// (or graded `InsufficientEvidence`) mean the exam is not finished, so it is not passed.
pub fn exam_passed(items: &[(u32, Option<Outcome>)]) -> bool {
    let total: u32 = items.iter().map(|(p, _)| *p).sum();
    if items.is_empty() || total == 0 {
        return false;
    }
    let mut earned = 0.0f64;
    for (points, outcome) in items {
        let share = match outcome {
            Some(Outcome::Correct) => 1.0,
            Some(Outcome::PartiallyCorrect) => 0.5,
            Some(Outcome::Incorrect) => 0.0,
            Some(Outcome::InsufficientEvidence) | None => return false,
        };
        earned += share * f64::from(*points);
    }
    earned / f64::from(total) >= EXAM_PASS_FRACTION
}

#[cfg(test)]
mod tests {
    use super::*;
    use contracts::{Concept, CourseId, CourseRequest, Level};
    use time::{Duration, macros::datetime};

    const NOW: OffsetDateTime = datetime!(2026-03-01 00:00 UTC);

    fn concept(title: &str, prereqs: &[ConceptId]) -> Concept {
        Concept {
            id: ConceptId::new(),
            title: title.into(),
            description: String::new(),
            prerequisites: prereqs.to_vec(),
            misconceptions: vec![],
        }
    }

    fn course(concepts: Vec<Concept>) -> Course {
        Course {
            id: CourseId::new(),
            request: CourseRequest {
                topic: "t".into(),
                goal: "g".into(),
                level: Level::Beginner,
            },
            title: "c".into(),
            summary: String::new(),
            concepts,
            created_at: NOW,
            author: "test".into(),
        }
    }

    fn input(id: ConceptId, state: MasteryState) -> ConceptInput {
        ConceptInput {
            state: ConceptState {
                concept: id,
                state,
                next_review_at: None,
                open_misconceptions: vec![],
                evidence: String::new(),
            },
            lesson_seen: true,
            transfer_correct: false,
            unaddressed_misconceptions: vec![],
        }
    }

    fn map(items: Vec<ConceptInput>) -> HashMap<ConceptId, ConceptInput> {
        items.into_iter().map(|i| (i.state.concept, i)).collect()
    }

    #[test]
    fn topological_order_puts_prerequisites_first() {
        let a = concept("a", &[]);
        let b = concept("b", &[a.id]);
        let c = concept("c", &[b.id, a.id]);
        // Listed out of order on purpose.
        let course = course(vec![c.clone(), b.clone(), a.clone()]);
        assert_eq!(topological_order(&course), vec![a.id, b.id, c.id]);
    }

    #[test]
    fn topological_order_survives_cycles_and_unknown_prereqs() {
        let mut a = concept("a", &[]);
        let b = concept("b", &[a.id]);
        a.prerequisites = vec![b.id, ConceptId::new()];
        let course = course(vec![a.clone(), b.clone()]);
        assert_eq!(topological_order(&course).len(), 2);
    }

    #[test]
    fn no_lesson_means_teach_first_concept() {
        let a = concept("a", &[]);
        let b = concept("b", &[a.id]);
        let c = course(vec![b.clone(), a.clone()]);
        assert_eq!(
            next_action(&c, &HashMap::new(), false, NOW),
            NextAction::Teach { concept: a.id }
        );
    }

    #[test]
    fn prerequisite_must_be_proficient_before_the_next_concept() {
        let a = concept("a", &[]);
        let b = concept("b", &[a.id]);
        let c = course(vec![a.clone(), b.clone()]);
        // a taught and developing: stay on a, do not move to b.
        let m = map(vec![input(a.id, MasteryState::Developing)]);
        assert_eq!(
            next_action(&c, &m, false, NOW),
            NextAction::Transfer { concept: a.id }
        );
    }

    #[test]
    fn practice_until_developing_then_transfer_then_move_on() {
        let a = concept("a", &[]);
        let b = concept("b", &[a.id]);
        let c = course(vec![a.clone(), b.clone()]);
        let m = map(vec![input(a.id, MasteryState::Introduced)]);
        assert_eq!(
            next_action(&c, &m, false, NOW),
            NextAction::Practice { concept: a.id }
        );
        let mut dev = input(a.id, MasteryState::Developing);
        dev.transfer_correct = true;
        assert_eq!(
            next_action(&c, &map(vec![dev]), false, NOW),
            NextAction::Practice { concept: a.id }
        );
        let m = map(vec![input(a.id, MasteryState::Proficient)]);
        assert_eq!(
            next_action(&c, &m, false, NOW),
            NextAction::Teach { concept: b.id }
        );
    }

    #[test]
    fn open_misconception_means_reteach_until_a_reteach_lesson_exists() {
        let a = concept("a", &[]);
        let c = course(vec![a.clone()]);
        let mut i = input(a.id, MasteryState::Developing);
        i.state.open_misconceptions = vec!["off by one".into()];
        i.unaddressed_misconceptions = vec!["off by one".into()];
        assert_eq!(
            next_action(&c, &map(vec![i.clone()]), false, NOW),
            NextAction::Reteach {
                concept: a.id,
                misconception: "off by one".into()
            }
        );
        // Re-teach lesson written but misconception not yet resolved: move on to practice.
        i.unaddressed_misconceptions.clear();
        assert_eq!(
            next_action(&c, &map(vec![i]), false, NOW),
            NextAction::Transfer { concept: a.id }
        );
    }

    #[test]
    fn regressed_concept_goes_back_to_practice() {
        let a = concept("a", &[]);
        let c = course(vec![a.clone()]);
        let m = map(vec![input(a.id, MasteryState::Regressed)]);
        assert_eq!(
            next_action(&c, &m, false, NOW),
            NextAction::Practice { concept: a.id }
        );
    }

    #[test]
    fn due_review_comes_before_new_material_but_not_before_the_concept_in_progress() {
        let a = concept("a", &[]);
        let b = concept("b", &[a.id]);
        let c = course(vec![a.clone(), b.clone()]);
        let mut ai = input(a.id, MasteryState::Proficient);
        ai.state.next_review_at = Some(NOW - Duration::days(1));
        // b has no lesson yet: review a first.
        assert_eq!(
            next_action(&c, &map(vec![ai.clone()]), false, NOW),
            NextAction::Review { concept: a.id }
        );
        // Not yet due: teach b.
        ai.state.next_review_at = Some(NOW + Duration::days(1));
        assert_eq!(
            next_action(&c, &map(vec![ai]), false, NOW),
            NextAction::Teach { concept: b.id }
        );
    }

    #[test]
    fn exam_when_all_proficient_and_none_passed_then_complete() {
        let a = concept("a", &[]);
        let b = concept("b", &[a.id]);
        let c = course(vec![a.clone(), b.clone()]);
        let m = map(vec![
            input(a.id, MasteryState::Proficient),
            input(b.id, MasteryState::Mastered),
        ]);
        assert_eq!(
            next_action(&c, &m, false, NOW),
            NextAction::Exam { course: c.id }
        );
        assert_eq!(next_action(&c, &m, true, NOW), NextAction::Complete);
    }

    #[test]
    fn due_review_beats_exam() {
        let a = concept("a", &[]);
        let c = course(vec![a.clone()]);
        let mut i = input(a.id, MasteryState::Mastered);
        i.state.next_review_at = Some(NOW - Duration::hours(1));
        assert_eq!(
            next_action(&c, &map(vec![i]), false, NOW),
            NextAction::Review { concept: a.id }
        );
    }

    #[test]
    fn empty_course_is_complete() {
        let c = course(vec![]);
        assert_eq!(
            next_action(&c, &HashMap::new(), false, NOW),
            NextAction::Complete
        );
    }

    #[test]
    fn exam_pass_threshold() {
        use Outcome::*;
        assert!(exam_passed(&[(10, Some(Correct)), (10, Some(Correct))]));
        // 10 + 5 of 20 = 75 percent.
        assert!(exam_passed(&[
            (10, Some(Correct)),
            (10, Some(PartiallyCorrect))
        ]));
        // 5 of 10 = 50 percent.
        assert!(!exam_passed(&[(10, Some(PartiallyCorrect))]));
        assert!(!exam_passed(&[(10, Some(Correct)), (10, None)]));
        assert!(!exam_passed(&[
            (10, Some(Correct)),
            (10, Some(InsufficientEvidence))
        ]));
        assert!(!exam_passed(&[]));
        assert!(!exam_passed(&[(0, Some(Correct))]));
    }
}

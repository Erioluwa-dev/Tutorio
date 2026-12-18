//! The derived, in-memory view of the event log. Pure data plus calls into `engine`; no IO.

use std::collections::HashMap;

use contracts::{
    Attempt, AttemptTarget, ConceptId, ContractError, Course, CourseId, EventBody, Exam, ExamId,
    Exercise, ExerciseId, ExerciseRole, LearnerState, Lesson, NextAction, Outcome, Submission,
};
use engine::{ConceptInput, EvidenceAttempt};
use time::OffsetDateTime;

#[derive(Default)]
pub(crate) struct Projection {
    courses: Vec<Course>,
    concept_course: HashMap<ConceptId, CourseId>,
    lessons: HashMap<ConceptId, Vec<Lesson>>,
    exercises: HashMap<ConceptId, Vec<Exercise>>,
    exams: HashMap<CourseId, Vec<Exam>>,
    attempts: HashMap<ConceptId, Vec<Attempt>>,
    misconceptions: HashMap<ConceptId, Vec<OpenMisconception>>,
    hints: HashMap<ExerciseId, u8>,
    /// Submissions not yet graded, at most one per target.
    pending: Vec<Submission>,
}

struct OpenMisconception {
    text: String,
    /// A re-teach lesson naming this misconception was written after it was recorded.
    addressed: bool,
}

/// Misconceptions are free text from an agent; compare loosely so "Off by one" and "off by one "
/// are the same one.
fn same(a: &str, b: &str) -> bool {
    a.trim().eq_ignore_ascii_case(b.trim())
}

impl Projection {
    pub(crate) fn apply(&mut self, body: &EventBody) {
        match body {
            EventBody::CourseCreated { course } => {
                for c in &course.concepts {
                    self.concept_course.insert(c.id, course.id);
                }
                // Replaying the same id replaces it rather than duplicating the course.
                if let Some(existing) = self.courses.iter_mut().find(|c| c.id == course.id) {
                    *existing = (**course).clone();
                } else {
                    self.courses.push((**course).clone());
                }
            }
            EventBody::LessonWritten { lesson } => {
                if let Some(target) = &lesson.reteach_of
                    && let Some(list) = self.misconceptions.get_mut(&lesson.concept)
                {
                    for m in list.iter_mut().filter(|m| same(&m.text, target)) {
                        m.addressed = true;
                    }
                }
                self.lessons
                    .entry(lesson.concept)
                    .or_default()
                    .push((**lesson).clone());
            }
            EventBody::ExerciseCreated { exercise } => {
                self.exercises
                    .entry(exercise.concept)
                    .or_default()
                    .push((**exercise).clone());
            }
            // Rejections are kept in the log for diagnostics but change no state.
            EventBody::ExerciseRejected { .. } => {}
            EventBody::ExamCreated { exam } => {
                self.exams
                    .entry(exam.course)
                    .or_default()
                    .push((**exam).clone());
            }
            EventBody::HintShown { exercise, level } => {
                let slot = self.hints.entry(*exercise).or_insert(0);
                *slot = (*slot).max(*level);
            }
            EventBody::SubmissionMade { submission } => {
                self.pending.retain(|p| p.target != submission.target);
                self.pending.push((**submission).clone());
            }
            EventBody::AttemptGraded { attempt } => {
                self.pending.retain(|p| p.target != attempt.target);
                self.attempts
                    .entry(attempt.concept)
                    .or_default()
                    .push((**attempt).clone());
            }
            EventBody::MisconceptionRecorded {
                concept,
                misconception,
            } => {
                let list = self.misconceptions.entry(*concept).or_default();
                if !list.iter().any(|m| same(&m.text, misconception)) {
                    list.push(OpenMisconception {
                        text: misconception.trim().to_string(),
                        addressed: false,
                    });
                }
            }
            EventBody::MisconceptionResolved {
                concept,
                misconception,
            } => {
                if let Some(list) = self.misconceptions.get_mut(concept) {
                    list.retain(|m| !same(&m.text, misconception));
                }
            }
        }
    }

    pub(crate) fn courses(&self) -> Vec<Course> {
        self.courses.clone()
    }

    pub(crate) fn course(&self, id: CourseId) -> Option<&Course> {
        self.courses.iter().find(|c| c.id == id)
    }

    pub(crate) fn lessons(&self, concept: ConceptId) -> Vec<Lesson> {
        self.lessons.get(&concept).cloned().unwrap_or_default()
    }

    pub(crate) fn exercises(&self, concept: ConceptId) -> Vec<Exercise> {
        self.exercises.get(&concept).cloned().unwrap_or_default()
    }

    pub(crate) fn exams(&self, course: CourseId) -> Vec<Exam> {
        self.exams.get(&course).cloned().unwrap_or_default()
    }

    pub(crate) fn attempts(&self, concept: ConceptId) -> Vec<Attempt> {
        self.attempts.get(&concept).cloned().unwrap_or_default()
    }

    pub(crate) fn exercise(&self, id: ExerciseId) -> Option<&Exercise> {
        self.exercises.values().flatten().find(|e| e.id == id)
    }

    pub(crate) fn exam(&self, id: ExamId) -> Option<&Exam> {
        self.exams.values().flatten().find(|e| e.id == id)
    }

    pub(crate) fn pending_submission(&self, target: &AttemptTarget) -> Option<&Submission> {
        self.pending.iter().find(|p| &p.target == target)
    }

    /// Ungraded submissions, oldest first.
    pub(crate) fn pending_submissions(&self) -> Vec<Submission> {
        let mut v = self.pending.clone();
        v.sort_by_key(|p| p.submitted_at);
        v
    }

    pub(crate) fn hints_shown(&self, id: ExerciseId) -> u8 {
        self.hints.get(&id).copied().unwrap_or(0)
    }

    pub(crate) fn course_of_concept(&self, concept: ConceptId) -> Option<CourseId> {
        self.concept_course.get(&concept).copied()
    }

    pub(crate) fn open_misconceptions(&self, concept: ConceptId) -> Vec<String> {
        self.misconceptions
            .get(&concept)
            .map(|l| l.iter().map(|m| m.text.clone()).collect())
            .unwrap_or_default()
    }

    /// An attempt as the mastery rules see it. The variant group is the exercise (or exam item)
    /// it targeted, so "two different kinds of question" means two different tasks.
    fn evidence(&self, a: &Attempt) -> EvidenceAttempt {
        let (group, is_transfer) = match &a.target {
            AttemptTarget::Exercise { id } => (
                format!("exercise:{id}"),
                self.exercise(*id)
                    .is_some_and(|e| e.role == ExerciseRole::Transfer),
            ),
            AttemptTarget::ExamItem { exam, index } => (format!("exam:{exam}:{index}"), false),
        };
        EvidenceAttempt {
            id: a.id,
            outcome: a.outcome,
            hints_used: a.hints_used,
            variant_group: group,
            is_transfer,
            at: a.submitted_at,
        }
    }

    fn concept_input(&self, concept: ConceptId, now: OffsetDateTime) -> ConceptInput {
        let evidence: Vec<EvidenceAttempt> = self
            .attempts
            .get(&concept)
            .map(|v| v.iter().map(|a| self.evidence(a)).collect())
            .unwrap_or_default();
        let taught = self.lessons.get(&concept).is_some_and(|l| !l.is_empty());
        let open = self.open_misconceptions(concept);
        let unaddressed = self
            .misconceptions
            .get(&concept)
            .map(|l| {
                l.iter()
                    .filter(|m| !m.addressed)
                    .map(|m| m.text.clone())
                    .collect()
            })
            .unwrap_or_default();
        let state = engine::compute_mastery(concept, taught, &evidence, open, now);
        ConceptInput {
            state,
            lesson_seen: taught,
            transfer_correct: engine::summarize_evidence(&evidence).transfer_correct > 0,
            unaddressed_misconceptions: unaddressed,
        }
    }

    fn course_or_err(&self, id: CourseId) -> Result<&Course, ContractError> {
        self.course(id)
            .ok_or_else(|| ContractError::NotFound(format!("course {id}")))
    }

    pub(crate) fn learner_state(
        &self,
        id: CourseId,
        now: OffsetDateTime,
    ) -> Result<LearnerState, ContractError> {
        let course = self.course_or_err(id)?;
        let concepts = course
            .concepts
            .iter()
            .map(|c| self.concept_input(c.id, now).state)
            .collect();
        Ok(LearnerState {
            course: id,
            concepts,
        })
    }

    /// Whether some exam of the course has been passed: the latest graded outcome per item,
    /// scored by `engine::exam_passed`.
    fn exam_passed(&self, course: CourseId) -> bool {
        self.exams(course).iter().any(|exam| {
            let items: Vec<(u32, Option<Outcome>)> = exam
                .items
                .iter()
                .enumerate()
                .map(|(index, item)| {
                    let latest = self.attempts.get(&item.concept).and_then(|v| {
                        v.iter()
                            .rfind(|a| {
                                a.target
                                    == AttemptTarget::ExamItem {
                                        exam: exam.id,
                                        index,
                                    }
                            })
                            .map(|a| a.outcome)
                    });
                    (item.points, latest)
                })
                .collect();
            engine::exam_passed(&items)
        })
    }

    pub(crate) fn next_action(
        &self,
        id: CourseId,
        now: OffsetDateTime,
    ) -> Result<NextAction, ContractError> {
        let course = self.course_or_err(id)?;
        let inputs: HashMap<ConceptId, ConceptInput> = course
            .concepts
            .iter()
            .map(|c| (c.id, self.concept_input(c.id, now)))
            .collect();
        Ok(engine::next_action(
            course,
            &inputs,
            self.exam_passed(id),
            now,
        ))
    }
}

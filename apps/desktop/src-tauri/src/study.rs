mod pilot;
mod sql;

use std::collections::BTreeMap;

use contracts::{AttemptId, ConceptId, CourseId, MasteryState, Outcome};
use engine::{EvidenceAttempt, compute_mastery};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use time::{
    Date, Duration, OffsetDateTime, format_description::well_known::Rfc3339,
    macros::format_description,
};

use crate::workspace::Workspace;

type StudyResult<T> = Result<T, String>;

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    Diagnostic,
    Practice,
    Quiz,
    Assignment,
    Exam,
    Review,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Subject {
    Statistics,
    History,
    Programming,
}

#[derive(Deserialize)]
#[serde(
    tag = "type",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub enum Action {
    Configure {
        topic: String,
        syllabus: String,
        exam_date: Option<String>,
        target_percent: u8,
    },
    LoadPilot {
        subject: Subject,
    },
    Generate,
    ReviewWritten {
        attempt_id: AttemptId,
    },
    RecordStudy {
        concept_id: ConceptId,
    },
    Start {
        activity_id: String,
    },
    SaveAnswers {
        attempt_id: AttemptId,
        answers: Vec<Answer>,
        assisted: bool,
    },
    Submit {
        attempt_id: AttemptId,
        answers: Vec<Answer>,
        assisted: bool,
    },
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Answer {
    question_id: String,
    text: String,
}

#[derive(Clone, Deserialize, Serialize)]
pub struct Concept {
    id: ConceptId,
    title: String,
    summary: String,
    example: String,
    source: String,
    #[serde(default)]
    studied: bool,
}

#[derive(Clone, Deserialize, Serialize)]
pub struct Activity {
    id: String,
    concept_id: ConceptId,
    kind: Kind,
    title: String,
    instructions: String,
    format: String,
    allowed_help: bool,
    duration_minutes: Option<u16>,
    questions: Vec<Question>,
}

#[derive(Clone, Deserialize, Serialize)]
pub struct Question {
    id: String,
    prompt: String,
    choices: Vec<String>,
    points: u16,
    key: Key,
    feedback: String,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(tag = "type", content = "value", rename_all = "snake_case")]
pub enum Key {
    Exact(String),
    Number(f64),
    Rubric(Vec<String>),
    SqlQuery,
}

#[derive(Clone, Copy, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
enum Status {
    InProgress,
    Submitted,
    TimedOut,
}

#[derive(Clone, Deserialize, Serialize)]
struct Attempt {
    id: AttemptId,
    activity_id: String,
    status: Status,
    started_at: i64,
    deadline: Option<i64>,
    submitted_at: Option<i64>,
    answers: Vec<Answer>,
    assisted: bool,
    score: Option<u16>,
    max_score: u16,
    feedback: Vec<StoredFeedback>,
}

#[derive(Clone, Copy, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
enum Verdict {
    Correct,
    Incorrect,
    Partial,
    NeedsReview,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct StoredFeedback {
    question_id: String,
    verdict: Verdict,
    message: String,
    points: u16,
    max_points: u16,
}

#[derive(Clone, Deserialize, Serialize)]
pub struct Study {
    topic: String,
    syllabus: String,
    exam_date: Option<String>,
    target_percent: u8,
    concepts: Vec<Concept>,
    activities: Vec<Activity>,
    attempts: Vec<Attempt>,
}

#[derive(Deserialize)]
pub struct GeneratedPlan {
    concepts: Vec<GeneratedConcept>,
}

#[derive(Deserialize)]
struct GeneratedConcept {
    title: String,
    summary: String,
    example: String,
    questions: [GeneratedQuestion; 5],
    assignment: String,
    rubric: Vec<String>,
    exam_minutes: u16,
}

#[derive(Deserialize)]
struct GeneratedQuestion {
    prompt: String,
    choices: Vec<String>,
    correct_index: usize,
    feedback: String,
}

impl GeneratedPlan {
    pub fn from_artifacts(artifacts: &[Value]) -> StudyResult<Self> {
        let mut concepts = Vec::new();
        for note in artifacts
            .iter()
            .filter(|item| item["kind"] == "create_note")
        {
            let note = &note["draft"];
            let title = note["title"]
                .as_str()
                .ok_or("A note is missing its title.")?;
            let find = |kind: &str| {
                artifacts
                    .iter()
                    .rev()
                    .find(|item| item["kind"] == kind && item["draft"]["title"] == title)
                    .map(|item| &item["draft"])
            };
            let quiz = find("create_quiz").ok_or("The tutor omitted a quiz artifact.")?;
            let assignment =
                find("set_assignment").ok_or("The tutor omitted an assignment artifact.")?;
            let exam = find("set_exam")
                .or_else(|| find("set_test"))
                .ok_or("The tutor omitted a timed assessment.")?;
            let mut questions = quiz["questions"]
                .as_array()
                .filter(|items| items.len() == 4)
                .ok_or("The quiz needs four questions.")?
                .clone();
            let exam_question = exam["questions"]
                .as_array()
                .filter(|items| items.len() == 1)
                .and_then(|items| items.first())
                .ok_or("The timed assessment needs one question.")?;
            questions.push(exam_question.clone());
            if assignment["format"] != "written" {
                return Err("Generated assignments must use the written response format.".into());
            }
            concepts.push(serde_json::from_value(json!({
                "title":title, "summary":note["summary"], "example":note["example"], "questions":questions,
                "assignment":assignment["instructions"], "rubric":assignment["rubric"], "exam_minutes":exam["minutes"],
            })).map_err(|_| "A generated artifact is incomplete.")?);
        }
        let plan = Self { concepts };
        if !(1..=6).contains(&plan.concepts.len())
            || !plan.concepts.iter().all(|concept| {
                bounded(&concept.title, 120)
                    && bounded(&concept.summary, 3000)
                    && bounded(&concept.example, 3000)
                    && bounded(&concept.assignment, 2000)
                    && (1..=5).contains(&concept.rubric.len())
                    && (1..=180).contains(&concept.exam_minutes)
                    && concept
                        .rubric
                        .iter()
                        .all(|criterion| bounded(criterion, 400))
                    && concept.questions.iter().all(|question| {
                        (2..=5).contains(&question.choices.len())
                            && question.correct_index < question.choices.len()
                            && bounded(&question.prompt, 1400)
                            && bounded(&question.feedback, 1400)
                            && question.choices.iter().all(|choice| bounded(choice, 800))
                            && question.choices.iter().enumerate().all(|(index, choice)| {
                                !question.choices[..index]
                                    .iter()
                                    .any(|other| other.trim().eq_ignore_ascii_case(choice.trim()))
                            })
                    })
            })
        {
            return Err("The tutor returned incomplete or duplicate assessment material.".into());
        }
        let distinct = |values: Vec<&str>| {
            let mut seen = std::collections::HashSet::new();
            values.into_iter().all(|text| {
                seen.insert(
                    text.split_whitespace()
                        .collect::<Vec<_>>()
                        .join(" ")
                        .to_lowercase(),
                )
            })
        };
        if !distinct(
            plan.concepts
                .iter()
                .map(|concept| concept.title.as_str())
                .collect(),
        ) || !distinct(
            plan.concepts
                .iter()
                .flat_map(|concept| {
                    concept
                        .questions
                        .iter()
                        .map(|question| question.prompt.as_str())
                })
                .collect(),
        ) {
            return Err("Generated notes and assessment questions must be distinct.".into());
        }
        Ok(plan)
    }

    pub fn blind_questions(&self) -> Value {
        json!(
            self.concepts
                .iter()
                .flat_map(|concept| concept.questions.iter())
                .map(|question| json!({"prompt":question.prompt,"choices":question.choices}))
                .collect::<Vec<_>>()
        )
    }

    pub fn agrees(&self, checks: &[usize]) -> bool {
        self.concepts
            .iter()
            .flat_map(|concept| concept.questions.iter())
            .map(|question| question.correct_index)
            .eq(checks.iter().copied())
    }
}

fn bounded(text: &str, max: usize) -> bool {
    !text.trim().is_empty() && text.len() <= max
}

impl Study {
    fn new(topic: String) -> Self {
        Self {
            topic,
            syllabus: String::new(),
            exam_date: None,
            target_percent: 70,
            concepts: Vec::new(),
            activities: Vec::new(),
            attempts: Vec::new(),
        }
    }

    pub fn generation_context(&self) -> (&str, &str) {
        (&self.topic, &self.syllabus)
    }

    fn apply(&mut self, action: Action, now: OffsetDateTime) -> StudyResult<()> {
        match action {
            Action::Configure {
                topic,
                syllabus,
                exam_date,
                target_percent,
            } => {
                if !(1..=150).contains(&topic.trim().chars().count()) || syllabus.len() > 32_000 {
                    return Err(
                        "Enter a topic up to 150 characters and a syllabus up to 32 KB.".into(),
                    );
                }
                if !(1..=100).contains(&target_percent) {
                    return Err("The target score must be between 1 and 100 percent.".into());
                }
                if let Some(date) = &exam_date {
                    Date::parse(date, format_description!("[year]-[month]-[day]"))
                        .map_err(|_| "Use a valid exam date.")?;
                }
                self.topic = topic.trim().to_owned();
                self.syllabus = syllabus;
                self.exam_date = exam_date;
                self.target_percent = target_percent;
            }
            Action::LoadPilot { subject } => {
                if !self.attempts.is_empty() || self.concepts.iter().any(|concept| concept.studied)
                {
                    return Err(
                        "Create another course to try a different pilot after starting work."
                            .into(),
                    );
                }
                let (concepts, activities) = pilot::catalog(subject);
                self.concepts = concepts;
                self.activities = activities;
            }
            Action::Generate | Action::ReviewWritten { .. } => {
                return Err("The selected tutor could not generate a study plan.".into());
            }
            Action::RecordStudy { concept_id } => {
                self.concepts
                    .iter_mut()
                    .find(|concept| concept.id == concept_id)
                    .ok_or("That concept is no longer available.")?
                    .studied = true;
            }
            Action::Start { activity_id } => self.start(activity_id, now)?,
            Action::SaveAnswers {
                attempt_id,
                answers,
                assisted,
            } => self.update(attempt_id, answers, assisted, false, now)?,
            Action::Submit {
                attempt_id,
                answers,
                assisted,
            } => self.update(attempt_id, answers, assisted, true, now)?,
        }
        Ok(())
    }

    fn start(&mut self, activity_id: String, now: OffsetDateTime) -> StudyResult<()> {
        let activity = self
            .activities
            .iter()
            .find(|activity| activity.id == activity_id)
            .ok_or("That activity is no longer available.")?;
        if self.attempts.iter().any(|attempt| {
            attempt.activity_id == activity.id && attempt.status == Status::InProgress
        }) {
            return Ok(());
        }
        if activity.kind == Kind::Exam
            && self
                .attempts
                .iter()
                .any(|attempt| attempt.activity_id == activity.id)
        {
            return Err("This practice exam already has a recorded result.".into());
        }
        if self.attempts.len() >= 300 {
            return Err("This course has reached its 300-attempt limit.".into());
        }
        self.attempts.push(Attempt {
            id: AttemptId::new(),
            activity_id,
            status: Status::InProgress,
            started_at: now.unix_timestamp(),
            deadline: activity
                .duration_minutes
                .map(|minutes| (now + Duration::minutes(minutes.into())).unix_timestamp()),
            submitted_at: None,
            answers: Vec::new(),
            assisted: false,
            score: None,
            max_score: activity
                .questions
                .iter()
                .map(|question| question.points)
                .sum(),
            feedback: Vec::new(),
        });
        Ok(())
    }

    fn update(
        &mut self,
        id: AttemptId,
        answers: Vec<Answer>,
        assisted: bool,
        submit: bool,
        now: OffsetDateTime,
    ) -> StudyResult<()> {
        let attempt = self
            .attempts
            .iter_mut()
            .find(|attempt| attempt.id == id)
            .ok_or("That attempt could not be found.")?;
        let activity = self
            .activities
            .iter()
            .find(|activity| activity.id == attempt.activity_id)
            .ok_or("That activity could not be found.")?;
        if attempt.status != Status::InProgress {
            return Ok(());
        }
        if assisted && !activity.allowed_help {
            return Err("This activity must be completed without assistance.".into());
        }
        let mut checked = BTreeMap::new();
        for answer in answers {
            if answer.text.len() > 24_000
                || !activity
                    .questions
                    .iter()
                    .any(|question| question.id == answer.question_id)
                || checked.insert(answer.question_id.clone(), answer).is_some()
            {
                return Err("The submission includes an invalid or duplicate answer.".into());
            }
        }
        attempt.answers = checked.into_values().collect();
        attempt.assisted |= assisted;
        if submit {
            grade(attempt, activity, Status::Submitted, now);
        }
        Ok(())
    }

    fn expire(&mut self, now: OffsetDateTime) -> bool {
        let mut changed = false;
        for attempt in &mut self.attempts {
            if attempt.status != Status::InProgress
                || attempt
                    .deadline
                    .is_none_or(|deadline| now.unix_timestamp() < deadline)
            {
                continue;
            }
            if let Some(activity) = self
                .activities
                .iter()
                .find(|activity| activity.id == attempt.activity_id)
            {
                grade(attempt, activity, Status::TimedOut, now);
                changed = true;
            }
        }
        changed
    }

    fn view(&self, course: CourseId, title: String, now: OffsetDateTime) -> Value {
        let concepts: Vec<_> = self
            .concepts
            .iter()
            .map(|concept| {
                let evidence = self.evidence(concept.id);
                let state =
                    compute_mastery(concept.id, concept.studied, &evidence, Vec::new(), now);
                let review_at = state.next_review_at.or_else(|| {
                    evidence
                        .iter()
                        .rev()
                        .find(|item| item.outcome == Outcome::Correct && item.hints_used == 0)
                        .map(|item| item.at + Duration::days(1))
                });
                (concept, state.state, review_at, evidence.len())
            })
            .collect();
        let covered = concepts
            .iter()
            .filter(|(_, state, _, _)| {
                matches!(state, MasteryState::Proficient | MasteryState::Mastered)
            })
            .count();
        let percent = if concepts.is_empty() {
            0
        } else {
            covered * 100 / concepts.len()
        };
        let next = self.next(&concepts, now);
        json!({
            "courseId": course, "title": title, "topic": self.topic, "examDate": self.exam_date,
            "targetPercent": self.target_percent, "syllabus": self.syllabus,
            "concepts": concepts.iter().map(|(concept, state, review_at, attempts)| json!({
                "id": concept.id, "title": concept.title, "summary": concept.summary, "example": concept.example,
                "source": concept.source, "mastery": state, "reviewAt": review_at.map(timestamp), "attemptCount": attempts,
            })).collect::<Vec<_>>(),
            "activities": self.activities.iter().map(|activity| json!({
                "id": activity.id, "kind": activity.kind, "title": activity.title, "instructions": activity.instructions,
                "format": activity.format, "allowedHelp": activity.allowed_help, "durationMinutes": activity.duration_minutes,
                "rubric": activity.questions.iter().filter_map(|question| match &question.key { Key::Rubric(criteria) => Some(criteria), _ => None }).flatten().collect::<Vec<_>>(),
                "questionCount": activity.questions.len(),
                "questions": activity.questions.iter().filter(|_| activity.kind != Kind::Exam || self.attempts.iter().any(|attempt| attempt.activity_id == activity.id))
                    .map(|question| json!({
                    "id": question.id, "prompt": question.prompt, "choices": question.choices, "points": question.points,
                })).collect::<Vec<_>>(),
            })).collect::<Vec<_>>(),
            "attempts": self.attempts.iter().map(|attempt| json!({
                "id": attempt.id, "activityId": attempt.activity_id, "status": attempt.status,
                "startedAt": timestamp_at(attempt.started_at), "deadline": attempt.deadline.and_then(timestamp_at),
                "answers": attempt.answers, "assisted": attempt.assisted, "score": attempt.score,
                "maxScore": attempt.max_score, "feedback": attempt.feedback,
            })).collect::<Vec<_>>(),
            "next": next,
            "readiness": {"percent": percent, "covered": covered, "total": concepts.len(),
                "targetPercent": self.target_percent, "examDate": self.exam_date},
        })
    }

    fn next(
        &self,
        concepts: &[(&Concept, MasteryState, Option<OffsetDateTime>, usize)],
        now: OffsetDateTime,
    ) -> Value {
        let find_activity = |id, kind| {
            self.activities
                .iter()
                .find(|activity| activity.concept_id == id && activity.kind == kind)
        };
        let recommendation = |title: String, description, concept, activity: Option<&Activity>| json!({"title": title, "description": description, "conceptId": concept, "activityId": activity.map(|activity| activity.id.as_str())});
        if let Some((concept, _, _, _)) = concepts
            .iter()
            .find(|(_, _, due, _)| due.is_some_and(|due| due <= now))
        {
            return recommendation(
                format!("Review {}", concept.title),
                "Try a fresh question to make the learning stick.",
                Some(concept.id),
                find_activity(concept.id, Kind::Review),
            );
        }
        for (concept, state, _, attempts) in concepts {
            if *attempts == 0
                && let Some(activity) = find_activity(concept.id, Kind::Diagnostic)
            {
                return recommendation(
                    activity.title.clone(),
                    "Find the part that needs practice.",
                    Some(concept.id),
                    Some(activity),
                );
            }
            if !concept.studied {
                return recommendation(
                    format!("Study {}", concept.title),
                    "Read the worked example and explain the key idea in your own words.",
                    Some(concept.id),
                    None,
                );
            }
            if !matches!(state, MasteryState::Proficient | MasteryState::Mastered) {
                let evidence = self.evidence(concept.id);
                let latest = evidence.last();
                let retry = latest
                    .as_ref()
                    .is_some_and(|attempt| attempt.outcome == Outcome::Incorrect);
                let variants = if retry || matches!(state, MasteryState::Developing) {
                    [Kind::Quiz, Kind::Practice, Kind::Review]
                } else {
                    [Kind::Practice, Kind::Quiz, Kind::Review]
                };
                let activity = variants
                    .into_iter()
                    .filter_map(|kind| find_activity(concept.id, kind))
                    .find(|activity| {
                        !evidence.iter().any(|item| {
                            item.variant_group == activity.id && item.outcome == Outcome::Correct
                        })
                    })
                    .or_else(|| find_activity(concept.id, Kind::Quiz));
                return recommendation(
                    format!("Practice {}", concept.title),
                    if retry {
                        "Use the feedback and try a different question."
                    } else {
                        "Answer independently to build evidence of mastery."
                    },
                    Some(concept.id),
                    activity,
                );
            }
        }
        if let Some(exam) = self.activities.iter().find(|activity| {
            activity.kind == Kind::Exam
                && !self.attempts.iter().any(|attempt| {
                    activity.id == attempt.activity_id && attempt.status != Status::InProgress
                })
        }) {
            return recommendation(
                exam.title.clone(),
                "Check your readiness under the time limit.",
                Some(exam.concept_id),
                Some(exam),
            );
        }
        recommendation(
            if concepts.is_empty() {
                "Build your study plan"
            } else {
                "Stay on track"
            }
            .into(),
            if concepts.is_empty() {
                "Load a pilot or ask your lead tutor to generate a plan."
            } else {
                "Check your results and return when review is due."
            },
            None,
            None,
        )
    }

    fn evidence(&self, concept: ConceptId) -> Vec<EvidenceAttempt> {
        let mut evidence: Vec<_> = self
            .attempts
            .iter()
            .filter_map(|attempt| {
                if attempt.assisted {
                    return None;
                }
                let activity = self.activities.iter().find(|activity| {
                    activity.id == attempt.activity_id && activity.concept_id == concept
                })?;
                let score = attempt.score?;
                let at = OffsetDateTime::from_unix_timestamp(attempt.submitted_at?).ok()?;
                let outcome = if score == attempt.max_score {
                    Outcome::Correct
                } else if score > 0 {
                    Outcome::PartiallyCorrect
                } else {
                    Outcome::Incorrect
                };
                Some(EvidenceAttempt {
                    id: attempt.id,
                    outcome,
                    hints_used: 0,
                    variant_group: activity.id.clone(),
                    is_transfer: matches!(activity.kind, Kind::Quiz | Kind::Review | Kind::Exam),
                    at,
                })
            })
            .collect();
        evidence.sort_by_key(|item| item.at);
        evidence
    }
}

fn grade(attempt: &mut Attempt, activity: &Activity, status: Status, now: OffsetDateTime) {
    attempt.feedback = activity
        .questions
        .iter()
        .map(|question| {
            let text = attempt
                .answers
                .iter()
                .find(|answer| answer.question_id == question.id)
                .map_or("", |answer| answer.text.trim());
            let verdict = match &question.key {
                Key::Exact(expected) => {
                    if text.eq_ignore_ascii_case(expected.trim()) {
                        Verdict::Correct
                    } else {
                        Verdict::Incorrect
                    }
                }
                Key::Number(expected) => {
                    if text
                        .parse::<f64>()
                        .is_ok_and(|actual| (actual - expected).abs() <= 0.00001)
                    {
                        Verdict::Correct
                    } else {
                        Verdict::Incorrect
                    }
                }
                Key::Rubric(_) if !text.is_empty() => Verdict::NeedsReview,
                Key::Rubric(_) => Verdict::Incorrect,
                Key::SqlQuery => {
                    if sql::correct(text) {
                        Verdict::Correct
                    } else {
                        Verdict::Incorrect
                    }
                }
            };
            let message = match (&question.key, verdict) {
                (Key::Rubric(criteria), Verdict::NeedsReview) => format!(
                    "Review your work against these criteria: {}.",
                    criteria.join("; ")
                ),
                (_, Verdict::Correct) => "Correct.".into(),
                _ => question.feedback.clone(),
            };
            StoredFeedback {
                question_id: question.id.clone(),
                verdict,
                message,
                points: if verdict == Verdict::Correct {
                    question.points
                } else {
                    0
                },
                max_points: question.points,
            }
        })
        .collect();
    attempt.score = (!attempt
        .feedback
        .iter()
        .any(|item| item.verdict == Verdict::NeedsReview))
    .then(|| attempt.feedback.iter().map(|item| item.points).sum());
    attempt.status = status;
    attempt.submitted_at = Some(now.unix_timestamp());
}

fn timestamp(at: OffsetDateTime) -> String {
    at.format(&Rfc3339).unwrap_or_default()
}

fn timestamp_at(at: i64) -> Option<String> {
    OffsetDateTime::from_unix_timestamp(at).ok().map(timestamp)
}

pub fn init(connection: &Connection) -> StudyResult<()> {
    connection.execute_batch(
        "CREATE TABLE IF NOT EXISTS desktop_study (course_id TEXT PRIMARY KEY, document TEXT NOT NULL);",
    ).map_err(storage)
}

pub fn change(
    workspace: &Workspace,
    course_id: CourseId,
    action: Option<Action>,
) -> StudyResult<Value> {
    with_study(workspace, course_id, |study, now| {
        if let Some(action) = action {
            // The deadline is also enforced when the GUI is closed, asleep or has a stale timer.
            study.apply(action, now)?;
            Ok(true)
        } else {
            Ok(false)
        }
    })
}

pub fn generation_context(
    workspace: &Workspace,
    course_id: CourseId,
) -> StudyResult<(String, String)> {
    let course = workspace.course(course_id)?;
    let study = read(&workspace.connection()?, course_id, course.title)?;
    if !study.concepts.is_empty() || !study.attempts.is_empty() {
        return Err("Start another course to generate a separate plan.".into());
    }
    let (topic, syllabus) = study.generation_context();
    Ok((topic.to_owned(), syllabus.to_owned()))
}

#[derive(Debug, Deserialize)]
pub struct CriterionReview {
    pub met: bool,
    pub evidence: String,
    pub feedback: String,
}

#[derive(Serialize)]
pub struct WrittenSubmission {
    question_id: String,
    question: String,
    answer: String,
    criteria: Vec<String>,
    points: u16,
}

pub fn written_submission(
    workspace: &Workspace,
    course_id: CourseId,
    id: AttemptId,
) -> StudyResult<WrittenSubmission> {
    let course = workspace.course(course_id)?;
    let study = read(&workspace.connection()?, course_id, course.title)?;
    let attempt = study
        .attempts
        .iter()
        .find(|attempt| attempt.id == id && attempt.status == Status::Submitted)
        .ok_or("Submit the assignment before requesting feedback.")?;
    let item = attempt
        .feedback
        .iter()
        .find(|item| item.verdict == Verdict::NeedsReview)
        .ok_or("This assignment has no open rubric review.")?;
    let activity = study
        .activities
        .iter()
        .find(|activity| activity.id == attempt.activity_id)
        .ok_or("That assignment could not be found.")?;
    let question = activity
        .questions
        .iter()
        .find(|question| question.id == item.question_id)
        .ok_or("That question could not be found.")?;
    let Key::Rubric(criteria) = &question.key else {
        return Err("This question does not have a rubric.".into());
    };
    let answer = attempt
        .answers
        .iter()
        .find(|answer| answer.question_id == item.question_id)
        .ok_or("This assignment has no written answer.")?;
    Ok(WrittenSubmission {
        question_id: item.question_id.clone(),
        question: question.prompt.clone(),
        answer: answer.text.clone(),
        criteria: criteria.clone(),
        points: question.points,
    })
}

pub fn apply_written_review(
    workspace: &Workspace,
    course: CourseId,
    id: AttemptId,
    submitted: WrittenSubmission,
    reviews: Vec<CriterionReview>,
) -> StudyResult<Value> {
    if reviews.len() != submitted.criteria.len()
        || reviews.iter().any(|review| {
            !bounded(&review.feedback, 1000)
                || (review.met
                    && (!bounded(&review.evidence, 800)
                        || !submitted.answer.contains(review.evidence.trim())))
        })
    {
        return Err(
            "The reviewer did not provide valid evidence for every rubric criterion.".into(),
        );
    }
    let met = reviews.iter().filter(|review| review.met).count();
    let points = (usize::from(submitted.points) * met / reviews.len()) as u16;
    with_study(workspace, course, |study, _| {
        let attempt = study
            .attempts
            .iter_mut()
            .find(|attempt| attempt.id == id)
            .ok_or("That submission is unavailable.")?;
        let item = attempt
            .feedback
            .iter_mut()
            .find(|item| {
                item.question_id == submitted.question_id && item.verdict == Verdict::NeedsReview
            })
            .ok_or("That submission is already reviewed.")?;
        item.verdict = if met == reviews.len() {
            Verdict::Correct
        } else if met > 0 {
            Verdict::Partial
        } else {
            Verdict::Incorrect
        };
        item.points = points;
        item.message = submitted
            .criteria
            .iter()
            .zip(reviews)
            .map(|(criterion, review)| {
                if review.met {
                    format!(
                        "{criterion}: {} Evidence: “{}”",
                        review.feedback,
                        review.evidence.trim()
                    )
                } else {
                    format!("{criterion}: {}", review.feedback)
                }
            })
            .collect::<Vec<_>>()
            .join("\n");
        attempt.score = Some(attempt.feedback.iter().map(|item| item.points).sum());
        Ok(true)
    })
}

pub fn install_plan(
    workspace: &Workspace,
    course_id: CourseId,
    context: (&str, &str),
    plan: GeneratedPlan,
) -> StudyResult<Value> {
    with_study(workspace, course_id, |study, _| {
        if !study.concepts.is_empty()
            || !study.attempts.is_empty()
            || study.generation_context() != context
        {
            return Err(
                "Your course changed while the tutor was preparing the plan. Try again.".into(),
            );
        }
        for (index, item) in plan.concepts.into_iter().enumerate() {
            let concept = Concept {
                id: ConceptId::new(),
                title: item.title,
                summary: item.summary,
                example: item.example,
                source: if context.1.trim().is_empty() {
                    "Tutor-generated lesson".into()
                } else {
                    "Tutor-generated from your course syllabus".into()
                },
                studied: false,
            };
            let questions = item.questions.map(|question| {
                let correct = question.choices[question.correct_index].clone();
                Question {
                    id: "q1".into(),
                    prompt: question.prompt,
                    choices: question.choices,
                    points: 1,
                    key: Key::Exact(correct),
                    feedback: question.feedback,
                }
            });
            let assignment = Question {
                id: "q1".into(),
                prompt: item.assignment,
                choices: Vec::new(),
                points: item.rubric.len() as u16,
                key: Key::Rubric(item.rubric),
                feedback: "Add your answer before handing in the assignment.".into(),
            };
            pilot::add(
                &mut study.activities,
                &concept,
                &format!("concept-{index}"),
                questions,
                assignment,
            );
            if let Some(exam) =
                study.activities.iter_mut().rev().find(|activity| {
                    activity.concept_id == concept.id && activity.kind == Kind::Exam
                })
            {
                exam.duration_minutes = Some(item.exam_minutes);
                exam.instructions = format!(
                    "Complete this mock in {} minute(s). Feedback appears after submission or the deadline.",
                    item.exam_minutes
                );
            }
            study.concepts.push(concept);
        }
        Ok(true)
    })
}

fn with_study(
    workspace: &Workspace,
    course_id: CourseId,
    change: impl FnOnce(&mut Study, OffsetDateTime) -> StudyResult<bool>,
) -> StudyResult<Value> {
    let course = workspace.course(course_id)?;
    let mut connection = workspace.connection()?;
    let tx = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(storage)?;
    let mut study = read(&tx, course_id, course.title.clone())?;
    let now = OffsetDateTime::now_utc();
    let expired = study.expire(now);
    let updated = change(&mut study, now)?;
    if expired || updated {
        let document = serde_json::to_string(&study).map_err(storage)?;
        tx.execute(
            "INSERT INTO desktop_study (course_id, document) VALUES (?1, ?2)
             ON CONFLICT (course_id) DO UPDATE SET document = excluded.document",
            params![course_id.to_string(), document],
        )
        .map_err(storage)?;
    }
    tx.commit().map_err(storage)?;
    Ok(study.view(course_id, course.title, now))
}

fn read(connection: &Connection, course_id: CourseId, title: String) -> StudyResult<Study> {
    let content: Option<String> = connection
        .query_row(
            "SELECT document FROM desktop_study WHERE course_id = ?1",
            [course_id.to_string()],
            |row| row.get(0),
        )
        .optional()
        .map_err(storage)?;
    content
        .map(|payload| serde_json::from_str(&payload).map_err(storage))
        .unwrap_or_else(|| Ok(Study::new(title)))
}

fn storage(_: impl std::fmt::Display) -> String {
    "Tutorio could not read or update the study workspace.".into()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pilot() -> Study {
        let mut study = Study::new("Statistics".into());
        study
            .apply(
                Action::LoadPilot {
                    subject: Subject::Statistics,
                },
                OffsetDateTime::UNIX_EPOCH,
            )
            .unwrap();
        study
    }

    fn answer(study: &mut Study, activity: &str, value: &str, assisted: bool, now: OffsetDateTime) {
        study.start(activity.into(), now).unwrap();
        let attempt = study.attempts.last().unwrap().id;
        study
            .update(
                attempt,
                vec![Answer {
                    question_id: "q1".into(),
                    text: value.into(),
                }],
                assisted,
                true,
                now,
            )
            .unwrap();
    }

    #[test]
    fn independent_work_moves_readiness_and_assisted_work_does_not() {
        let mut study = pilot();
        let now = OffsetDateTime::UNIX_EPOCH;
        let course = CourseId::new();
        let id = study.concepts[0].id;
        answer(
            &mut study,
            "interval-diagnostic",
            "How many individual values fall in the interval",
            false,
            now,
        );
        assert_eq!(
            study.view(course, "Statistics".into(), now)["next"]["conceptId"],
            json!(id)
        );
        study
            .apply(Action::RecordStudy { concept_id: id }, now)
            .unwrap();
        answer(
            &mut study,
            "interval-practice",
            "Collecting a larger comparable sample",
            true,
            now,
        );
        answer(
            &mut study,
            "interval-quiz",
            "The interval estimates the average, not individual wait times",
            false,
            now,
        );
        assert_eq!(
            study.view(course, "Statistics".into(), now)["readiness"]["covered"],
            0
        );
        answer(
            &mut study,
            "interval-practice",
            "Collecting a larger comparable sample",
            false,
            now,
        );
        assert_eq!(
            study.view(course, "Statistics".into(), now)["readiness"]["covered"],
            1
        );
        assert_eq!(
            study.view(course, "Statistics".into(), now + Duration::days(8))["next"]["activityId"],
            "interval-review"
        );
    }

    #[test]
    fn timer_grades_only_saved_answers_and_hides_exam_until_start() {
        let mut study = pilot();
        let course = CourseId::new();
        let now = OffsetDateTime::UNIX_EPOCH;
        let view = study.view(course, "Statistics".into(), now);
        let exam = view["activities"]
            .as_array()
            .unwrap()
            .iter()
            .find(|activity| activity["id"] == "interval-exam")
            .unwrap();
        assert!(exam["questions"].as_array().unwrap().is_empty());
        study.start("interval-exam".into(), now).unwrap();
        let id = study.attempts[0].id;
        let answers = vec![Answer {
            question_id: "q1".into(),
            text: "It usually grows".into(),
        }];
        assert!(study.update(id, answers.clone(), true, false, now).is_err());
        study
            .update(id, answers, false, false, now + Duration::seconds(20))
            .unwrap();
        assert!(study.expire(now + Duration::minutes(2)));
        study
            .update(id, Vec::new(), false, true, now + Duration::minutes(3))
            .unwrap();
        let attempt = &study.view(course, "Statistics".into(), now)["attempts"][0];
        assert_eq!(attempt["status"], "timed_out");
        assert_eq!(attempt["score"], 1);
        assert!(!serde_json::to_string(attempt).unwrap().contains("\"key\""));
    }

    #[test]
    fn database_reopens_exam_answers_and_releases_feedback_after_submission() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("tutorio.db");
        let workspace = Workspace::open(&path).unwrap();
        init(&workspace.connection().unwrap()).unwrap();
        let course = workspace.create_course("Statistics").unwrap().id;
        change(
            &workspace,
            course,
            Some(Action::LoadPilot {
                subject: Subject::Statistics,
            }),
        )
        .unwrap();
        let view = change(
            &workspace,
            course,
            Some(Action::Start {
                activity_id: "interval-exam".into(),
            }),
        )
        .unwrap();
        let id = serde_json::from_value(view["attempts"][0]["id"].clone()).unwrap();
        let answers = vec![Answer {
            question_id: "q1".into(),
            text: "It usually grows".into(),
        }];
        change(
            &workspace,
            course,
            Some(Action::SaveAnswers {
                attempt_id: id,
                answers: answers.clone(),
                assisted: false,
            }),
        )
        .unwrap();
        drop(workspace);
        let reopened = Workspace::open(&path).unwrap();
        let restored = change(&reopened, course, None).unwrap();
        assert_eq!(
            restored["attempts"][0]["answers"][0]["text"],
            "It usually grows"
        );
        assert!(
            restored["attempts"][0]["feedback"]
                .as_array()
                .unwrap()
                .is_empty()
        );
        let submitted = change(
            &reopened,
            course,
            Some(Action::Submit {
                attempt_id: id,
                answers,
                assisted: false,
            }),
        )
        .unwrap();
        assert_eq!(submitted["attempts"][0]["score"], 1);
    }
}

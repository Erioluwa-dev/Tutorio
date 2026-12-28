mod checks;
pub mod depth;
mod pilot;
mod readiness;
mod sql;
pub mod flashcards;
pub mod reminders;

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

use contracts::{AttemptId, ConceptId, CourseId, MasteryState, Outcome};
use engine::{EvidenceAttempt, compute_mastery_with_diagnostics};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use time::{
    Date, Duration, OffsetDateTime, UtcOffset, format_description::well_known::Rfc3339,
    macros::format_description,
};

use crate::attachments::{self, ImageRef, MAX_IMAGES_PER_TARGET, ResolvedImage};
use crate::notes_pdf::{self, Formula, NoteSection};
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
pub enum Assessment {
    Quiz,
    Mock,
}

impl Assessment {
    pub fn kind(self) -> Kind {
        match self {
            Self::Quiz => Kind::Quiz,
            Self::Mock => Kind::Exam,
        }
    }

    pub fn count(self) -> usize {
        match self {
            Self::Quiz => ASSESSMENT_SIZE,
            Self::Mock => CONCEPT_MOCK_SIZE,
        }
    }

    pub fn tool(self) -> &'static str {
        match self {
            Self::Quiz => "create_quiz",
            Self::Mock => "set_exam",
        }
    }
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Subject {
    Statistics,
    History,
    Programming,
}

#[derive(Clone, Copy, Default, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Familiarity {
    #[default]
    Beginner,
    Intermediate,
    Advanced,
}

impl Familiarity {
    pub fn guidance(self) -> &'static str {
        match self {
            Self::Beginner => "Start from zero assumed jargon: define every prerequisite, symbol, unit, and sign convention in plain language, build physical or concrete intuition before formalism, derive relationships step by step, and show every reasoning move.",
            Self::Intermediate => "Connect familiar fundamentals to the full formal theory, derive key relationships, unpack subtle nuances, assumptions, and failure modes, and explain every decision in multi-step problems.",
            Self::Advanced => "Cover rigorous derivations, hidden assumptions, limiting and boundary regimes, non-ideal edge cases, counter-examples, and synthesis across topics while keeping notation explicit.",
        }
    }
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
        #[serde(default)]
        familiarity: Familiarity,
        #[serde(default)]
        university_level: Option<u16>,
        #[serde(default)]
        images: Option<Vec<ImageRef>>,
    },
    /// The learner's goal setup (K-004): a confirmed chat proposal arrives here. An absent exam date keeps the
    /// stored one.
    SetGoal {
        #[serde(default)]
        exam_date: Option<String>,
        target_percent: u8,
        preparedness: u8,
        hours_per_week: u8,
    },
    LoadPilot {
        subject: Subject,
    },
    PlanRoadmap,
    Generate {
        #[serde(default)]
        subtopic: Option<String>,
    },
    GenerateAssessment {
        concept_id: ConceptId,
        assessment: Assessment,
        #[serde(default)]
        topics: Option<Vec<String>>,
    },
    ReviewWritten {
        attempt_id: AttemptId,
    },
    GenerateFlashcards {
        concept_id: ConceptId,
    },
    /// Notes, a practice quiz and flashcards for one study topic: a saved guide, or a roadmap topic by title.
    BuildStudyPack {
        #[serde(default)]
        concept_id: Option<ConceptId>,
        #[serde(default)]
        subtopic: Option<String>,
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
    #[serde(default)]
    images: Vec<ImageRef>,
}

#[derive(Clone, Deserialize, Serialize)]
pub struct Concept {
    id: ConceptId,
    title: String,
    summary: String,
    #[serde(default)]
    body: String,
    #[serde(default)]
    formulas: Vec<Formula>,
    example: String,
    source: String,
    #[serde(default)]
    studied: bool,
    #[serde(default)]
    course_exam_question: Option<Question>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    course_exam_questions: Vec<Question>,
    /// Hand-drawn diagrams, placed in the body or example with `[[diagram N]]` lines.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    diagrams: Vec<Value>,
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
    #[serde(default)]
    mock_concepts: BTreeMap<String, ConceptId>,
}

#[derive(Clone, Deserialize, Serialize)]
pub struct Question {
    id: String,
    prompt: String,
    choices: Vec<String>,
    points: u16,
    key: Key,
    feedback: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    diagram: Option<Value>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    evidence: Vec<AssessmentEvidence>,
    /// D-002: the checker's blind solve, kept for the answer status. Never sent to the UI.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    check: Option<checks::CheckRecord>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AssessmentEvidence {
    pub source_id: String,
    pub revision: i64,
    pub position: usize,
    pub title: String,
    pub section: String,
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

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct RoadmapItem {
    pub title: String,
    pub summary: String,
    #[serde(default)]
    pub subtopics: Vec<String>,
}

#[derive(Clone)]
pub(crate) struct IndexedGuide {
    pub id: String,
    pub title: String,
    pub text: String,
    pub subtopics: Vec<String>,
}

pub(crate) fn indexed_guides(workspace: &Workspace, course_id: CourseId) -> StudyResult<Vec<IndexedGuide>> {
    let course = workspace.course(course_id)?;
    indexed_guides_from_connection(&workspace.connection()?, course_id, course.title)
}

pub(crate) fn indexed_guides_from_connection(connection: &Connection, course_id: CourseId, title: String) -> StudyResult<Vec<IndexedGuide>> {
    let study = read(connection, course_id, title)?;
    Ok(study.concepts.iter().map(|concept| {
        let subtopics = study.roadmap.iter()
            .find(|item| normalized(&item.title) == normalized(&concept.title))
            .map(|item| item.subtopics.clone())
            .unwrap_or_default();
        let text = [&concept.summary, &concept.body, &concept.example]
            .into_iter().filter(|part| !part.trim().is_empty()).cloned().collect::<Vec<_>>().join("\n\n");
        IndexedGuide {
            id: format!("guide:{course_id}:{}", concept.id),
            title: concept.title.clone(),
            text: if text.trim().is_empty() { concept.title.clone() } else { text },
            subtopics,
        }
    }).collect())
}

#[derive(Clone, Deserialize, Serialize)]
pub struct Study {
    topic: String,
    syllabus: String,
    #[serde(default)]
    images: Vec<ImageRef>,
    exam_date: Option<String>,
    target_percent: u8,
    #[serde(default)]
    familiarity: Familiarity,
    #[serde(default)]
    university_level: Option<u16>,
    /// How ready the learner feels, 1 (not at all) to 5 (fully). Separate from `familiarity`, which sets teaching depth.
    #[serde(default)]
    preparedness: Option<u8>,
    #[serde(default)]
    hours_per_week: Option<u8>,
    #[serde(default)]
    roadmap: Vec<RoadmapItem>,
    concepts: Vec<Concept>,
    activities: Vec<Activity>,
    attempts: Vec<Attempt>,
}

/// Questions in each diagnostic, guided practice, transfer quiz and recall review.
pub(super) const ASSESSMENT_SIZE: usize = 10;
/// Questions in each concept's timed mock.
pub(super) const CONCEPT_MOCK_SIZE: usize = 30;
/// Questions each concept keeps back for the whole-course mock.
#[cfg(test)]
pub(super) const COURSE_MOCK_SHARE: usize = ASSESSMENT_SIZE;
#[cfg(test)]
pub(super) const QUIZ_DRAFT_SIZE: usize = 4 * ASSESSMENT_SIZE;
#[cfg(test)]
pub(super) const EXAM_DRAFT_SIZE: usize = CONCEPT_MOCK_SIZE + COURSE_MOCK_SHARE;
/// Shortest time allowed for a concept mock.
pub(super) const MOCK_MIN_MINUTES: u16 = 30;
/// Written assignments a concept may have.
#[cfg(test)]
pub(super) const MAX_ASSIGNMENTS: usize = 3;
pub(super) const NOTE_SUMMARY_MAX: usize = 4_000;
pub(super) const NOTE_BODY_MAX: usize = 48_000;
pub(super) const NOTE_EXAMPLE_MAX: usize = 18_000;
pub(super) const MAX_FORMULAS: usize = 16;
/// Most words a newly written concept note may hold across its summary, body and worked examples.
/// Together with the formula and diagram caps below this keeps a concept guide PDF within 12 pages.
/// Older stored notes stay valid under the larger stored-size limits above.
pub(super) const NOTE_WORD_LIMIT: usize = 2_500;
/// Key formulas a newly written note may list.
pub(super) const NOTE_FORMULA_LIMIT: usize = 6;
/// Diagrams a newly written note may draw.
pub(super) const NOTE_DIAGRAM_LIMIT: usize = 4;
/// The heading that starts a note's optional extension material, always last in `body`.
const PRACTICE_DIRECTION: &str = "Cover the solution to the last worked example and solve it independently. Explain why the method applies, then compare your reasoning with the worked solution.";
pub(super) const GO_DEEPER_HEADING: &str = "## Go deeper";

/// Words a reader sees in note Markdown. Each `$...$` or `$$...$$` span counts as one word,
/// `[[diagram N]]` lines and Markdown punctuation (table rules, `#`, `>`) count as none.
pub(super) fn note_words(markdown: &str) -> usize {
    let mut words = 0;
    let mut rest = markdown;
    while let Some(start) = rest.find('$') {
        words += prose_words(&rest[..start]);
        let fence = if rest[start..].starts_with("$$") { "$$" } else { "$" };
        let after = &rest[start + fence.len()..];
        match after.find(fence) {
            Some(end) => {
                words += 1;
                rest = &after[end + fence.len()..];
            }
            None => {
                rest = after;
            }
        }
    }
    words + prose_words(rest)
}

fn prose_words(text: &str) -> usize {
    text.lines()
        .filter(|line| crate::diagram::marker(line).is_none())
        .flat_map(str::split_whitespace)
        .filter(|token| token.chars().any(char::is_alphanumeric))
        .count()
}

/// Splits a note body into its core part and its optional `## Go deeper` part (heading removed).
pub(super) fn split_go_deeper(body: &str) -> (&str, &str) {
    let mut offset = 0;
    for line in body.split_inclusive('\n') {
        if line.trim().eq_ignore_ascii_case(GO_DEEPER_HEADING) {
            return (&body[..offset], &body[offset + line.len()..]);
        }
        offset += line.len();
    }
    (body, "")
}
pub(super) const QUESTION_PROMPT_MAX: usize = 2_400;
pub(super) const QUESTION_FEEDBACK_MAX: usize = 2_800;
pub(super) const ROADMAP_MIN_ITEMS: usize = 1;
pub(super) const ROADMAP_MAX_ITEMS: usize = 3;
/// Generated concepts needed before the whole-course mock opens, so it always has 30 or more questions.
const COURSE_MOCK_MIN_CONCEPTS: usize = 3;

pub struct GeneratedPlan {
    concepts: Vec<GeneratedConcept>,
    evidence_map: BTreeMap<String, AssessmentEvidence>,
}

#[derive(Deserialize)]
struct GeneratedConcept {
    title: String,
    #[cfg(test)]
    summary: String,
    #[cfg(test)]
    body: String,
    #[cfg(test)]
    #[serde(default)]
    formulas: Vec<Formula>,
    #[cfg(test)]
    example: String,
    #[cfg(test)]
    #[serde(default)]
    diagrams: Vec<Value>,
    questions: Vec<GeneratedQuestion>,
    #[cfg(test)]
    assignments: Vec<GeneratedAssignment>,
    exam_minutes: u16,
}

#[cfg(test)]
#[derive(Deserialize)]
struct GeneratedAssignment {
    instructions: String,
    rubric: Vec<String>,
}

#[derive(Deserialize)]
struct GeneratedQuestion {
    #[serde(default)]
    diagram: Option<Value>,
    prompt: String,
    choices: Vec<String>,
    correct_index: usize,
    feedback: String,
    #[serde(default)]
    evidence: Vec<String>,
    /// The checker's latest blind solve of this question, saved with it on install.
    #[serde(skip)]
    check: Option<checks::CheckRecord>,
}

impl GeneratedPlan {
    #[cfg(test)]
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
            let assignments: Vec<&Value> = artifacts
                .iter()
                .filter(|item| item["kind"] == "set_assignment" && item["draft"]["title"] == title)
                .map(|item| &item["draft"])
                .collect();
            if assignments.is_empty() {
                return Err("The tutor omitted an assignment artifact.".into());
            }
            let exam = find("set_exam")
                .or_else(|| find("set_test"))
                .ok_or("The tutor omitted a timed assessment.")?;
            let mut questions = quiz["questions"]
                .as_array()
                .filter(|items| items.len() == QUIZ_DRAFT_SIZE)
                .ok_or("Provide forty quiz questions: ten each for diagnostic, practice, transfer and recall.")?
                .clone();
            let exam_questions = exam["questions"]
                .as_array()
                .filter(|items| items.len() == EXAM_DRAFT_SIZE)
                .ok_or("Provide forty exam questions: thirty for the concept mock and ten for the course mock.")?;
            questions.extend(exam_questions.iter().cloned());
            if assignments.iter().any(|assignment| assignment["format"] != "written") {
                return Err("Generated assignments must use the written response format.".into());
            }
            let mut seen_assignments = HashSet::new();
            let assignments: Vec<Value> = assignments
                .into_iter()
                .filter(|assignment| {
                    seen_assignments.insert(normalized(assignment["instructions"].as_str().unwrap_or("")))
                })
                .map(|assignment| json!({"instructions": assignment["instructions"], "rubric": assignment["rubric"]}))
                .collect();
            let diagrams = note
                .get("diagrams")
                .filter(|v| v.is_array())
                .cloned()
                .unwrap_or_else(|| json!([]));
            let body = note["body"]
                .as_str()
                .filter(|text| bounded(text, NOTE_BODY_MAX))
                .ok_or("The tutor omitted the concept explanation.")?;
            let formulas = note
                .get("formulas")
                .filter(|v| v.is_array())
                .cloned()
                .unwrap_or_else(|| json!([]));
            concepts.push(serde_json::from_value(json!({
                "title":title, "summary":note["summary"], "body":body, "formulas":formulas,
                "example":note["example"], "diagrams":diagrams, "questions":questions,
                "assignments":assignments, "exam_minutes":exam["minutes"],
            })).map_err(|_| "A generated artifact is incomplete.")?);
        }
        let plan = Self { concepts, evidence_map: BTreeMap::new() };
        if !(1..=6).contains(&plan.concepts.len())
            || !plan.concepts.iter().all(|concept| {
                bounded(&concept.title, 140)
                    && bounded(&concept.summary, NOTE_SUMMARY_MAX)
                    && concept.formulas.len() <= MAX_FORMULAS
                    && concept.formulas.iter().all(|f| bounded(&f.latex, 800) && bounded(&f.meaning, 600))
                    && bounded(&concept.example, NOTE_EXAMPLE_MAX)
                    && concept.diagrams.len() <= crate::diagram::MAX_PER_NOTE
                    && concept.diagrams.iter().all(|d| crate::diagram::validate(d).is_ok())
                    && (1..=MAX_ASSIGNMENTS).contains(&concept.assignments.len())
                    && concept.assignments.iter().all(|assignment| {
                        bounded(&assignment.instructions, 4000)
                            && (1..=6).contains(&assignment.rubric.len())
                            && assignment.rubric.iter().all(|criterion| bounded(criterion, 600))
                    })
                    && (MOCK_MIN_MINUTES..=180).contains(&concept.exam_minutes)
                    && concept.questions.iter().all(question_ok)
            })
        {
            return Err("The tutor returned incomplete or duplicate assessment material.".into());
        }
        let distinct = |values: Vec<&str>| {
            let mut seen = HashSet::new();
            values.into_iter().all(|text| seen.insert(normalized(text)))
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

    fn questions(&self) -> impl Iterator<Item = &GeneratedQuestion> {
        self.concepts.iter().flat_map(|concept| concept.questions.iter())
    }

    pub fn question_count(&self) -> usize {
        self.questions().count()
    }

    #[cfg(test)]
    pub fn blind_questions(&self) -> Value {
        self.blind_subset(&(0..self.question_count()).collect::<Vec<_>>())
    }

    /// The questions at the given positions, without answer keys, for the independent checker.
    pub fn blind_subset(&self, positions: &[usize]) -> Value {
        let all: Vec<&GeneratedQuestion> = self.questions().collect();
        json!(
            positions
                .iter()
                .filter_map(|position| all.get(*position))
                .map(|question| match &question.diagram {
                    Some(diagram) => json!({"prompt":question.prompt,"choices":question.choices,"diagram":diagram}),
                    None => json!({"prompt":question.prompt,"choices":question.choices}),
                })
                .collect::<Vec<_>>()
        )
    }

    #[cfg(test)]
    pub fn agrees(&self, checks: &[usize]) -> bool {
        self.questions()
            .map(|question| question.correct_index)
            .eq(checks.iter().copied())
    }

    /// Positions (in the order of `blind_subset(positions)`) whose key differs from the checker's answers.
    #[cfg(test)]
    pub fn disagreements(&self, positions: &[usize], checks: &[usize]) -> Vec<usize> {
        let all: Vec<&GeneratedQuestion> = self.questions().collect();
        positions
            .iter()
            .enumerate()
            .filter(|(index, position)| {
                all.get(**position).is_none_or(|question| checks.get(*index) != Some(&question.correct_index))
            })
            .map(|(_, position)| *position)
            .collect()
    }

    /// Saves the checker's blind answers (in the order of `blind_subset(positions)`) on the
    /// questions and returns the positions whose key differs from them.
    pub fn record_blind(&mut self, checker: &str, positions: &[usize], answers: &[Option<usize>]) -> Vec<usize> {
        for (index, position) in positions.iter().enumerate() {
            if let Some(question) = self.question_mut(*position) {
                let replaced = question.check.as_ref().is_some_and(|check| check.replaced);
                question.check = Some(checks::CheckRecord {
                    checker: checker.to_owned(),
                    blind_answer: answers.get(index).copied().flatten(),
                    replaced,
                });
            }
        }
        let all: Vec<&GeneratedQuestion> = self.questions().collect();
        positions
            .iter()
            .filter(|position| {
                all.get(**position).is_none_or(|question| {
                    question.check.as_ref().and_then(|check| check.blind_answer) != Some(question.correct_index)
                })
            })
            .copied()
            .collect()
    }

    fn question_mut(&mut self, position: usize) -> Option<&mut GeneratedQuestion> {
        self.concepts.iter_mut().flat_map(|concept| concept.questions.iter_mut()).nth(position)
    }

    /// The questions at the given positions in the tutor's original numbering (1-based), for a repair request.
    pub fn keyed_subset(&self, positions: &[usize]) -> Value {
        let all: Vec<&GeneratedQuestion> = self.questions().collect();
        json!(
            positions
                .iter()
                .filter_map(|position| all.get(*position).map(|question| (position, question)))
                .map(|(position, question)| json!({
                    "number": position + 1, "prompt": question.prompt, "choices": question.choices,
                    "correct_index": question.correct_index, "feedback": question.feedback, "diagram": question.diagram,
                    "evidence": question.evidence,
                }))
                .collect::<Vec<_>>()
        )
    }

    /// Replaces questions by their 1-based number from `replace_questions` artifacts. Returns the
    /// positions that changed; fails if a replacement is invalid or repeats another question.
    pub fn replace_questions(&mut self, artifacts: &[Value], allowed: &[usize]) -> StudyResult<Vec<usize>> {
        let mut replaced = Vec::new();
        for item in artifacts.iter().filter(|item| item["kind"] == "replace_questions") {
            for raw in item["draft"]["questions"].as_array().into_iter().flatten() {
                let position = raw["number"]
                    .as_u64()
                    .and_then(|n| usize::try_from(n).ok())
                    .and_then(|n| n.checked_sub(1))
                    .filter(|position| allowed.contains(position))
                    .ok_or("The tutor replaced a question it was not asked to fix.")?;
                let mut fields = raw.clone();
                if let Some(object) = fields.as_object_mut() {
                    object.remove("number");
                }
                let question: GeneratedQuestion = serde_json::from_value(fields)
                    .map_err(|_| "A replacement question is incomplete.")?;
                if !question_ok(&question) || !evidence_labels_ok(&question.evidence, &self.evidence_map.keys().cloned().collect()) {
                    return Err("A replacement question is incomplete or has duplicate choices.".into());
                }
                let mut question = question;
                if let Some(slot) = self.question_mut(position) {
                    question.check = slot.check.take().map(|check| checks::CheckRecord {
                        blind_answer: None,
                        replaced: true,
                        ..check
                    });
                    *slot = question;
                }
                replaced.push(position);
            }
        }
        let mut seen = HashSet::new();
        if !self.questions().all(|question| seen.insert(normalized(&question.prompt))) {
            return Err("Replacement questions must differ from the other questions.".into());
        }
        replaced.sort_unstable();
        replaced.dedup();
        Ok(replaced)
    }
}

pub fn roadmap_from_artifacts(artifacts: &[Value]) -> StudyResult<Vec<RoadmapItem>> {
    let draft = artifacts
        .iter()
        .rev()
        .find(|item| item["kind"] == "set_roadmap")
        .map(|item| &item["draft"]["items"])
        .ok_or("The tutor did not return a course roadmap. Try again.")?;
    let items: Vec<RoadmapItem> = serde_json::from_value(draft.clone())
        .map_err(|_| "The course roadmap was incomplete.")?;
    let mut seen = HashSet::new();
    if !(ROADMAP_MIN_ITEMS..=ROADMAP_MAX_ITEMS).contains(&items.len())
        || !items.iter().all(|item| {
            bounded(&item.title, 140)
                && seen.insert(normalized(&item.title))
                && bounded(&item.summary, 1500)
                && (1..=10).contains(&item.subtopics.len())
                && item.subtopics.iter().all(|sub| bounded(sub, 350))
        })
    {
        return Err("The tutor returned an incomplete or duplicate course roadmap.".into());
    }
    Ok(items)
}

fn question_ok(question: &GeneratedQuestion) -> bool {
    (2..=5).contains(&question.choices.len())
        && question.correct_index < question.choices.len()
        && bounded(&question.prompt, QUESTION_PROMPT_MAX)
        && bounded(&question.feedback, QUESTION_FEEDBACK_MAX)
        && question.choices.iter().all(|choice| bounded(choice, 1000))
        && question.choices.iter().enumerate().all(|(index, choice)| {
            !question.choices[..index]
                .iter()
                .any(|other| other.trim().eq_ignore_ascii_case(choice.trim()))
        })
        && question.diagram.as_ref().is_none_or(|diagram| crate::diagram::validate(diagram).is_ok())
}

fn evidence_labels_ok(labels: &[String], allowed: &HashSet<String>) -> bool {
    (1..=3).contains(&labels.len()) && labels.iter().all(|label| allowed.contains(label))
        && labels.iter().collect::<HashSet<_>>().len() == labels.len()
}

fn bounded(text: &str, max: usize) -> bool {
    !text.trim().is_empty() && text.len() <= max
}

fn normalized(text: &str) -> String {
    text.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

impl Study {
    fn new(topic: String) -> Self {
        Self {
            topic,
            syllabus: String::new(),
            images: Vec::new(),
            exam_date: None,
            target_percent: 70,
            familiarity: Familiarity::default(),
            university_level: None,
            preparedness: None,
            hours_per_week: None,
            roadmap: Vec::new(),
            concepts: Vec::new(),
            activities: Vec::new(),
            attempts: Vec::new(),
        }
    }

    fn apply(&mut self, action: Action, now: OffsetDateTime) -> StudyResult<()> {
        match action {
            Action::Configure {
                topic,
                syllabus,
                exam_date,
                target_percent,
                familiarity,
                university_level,
                images,
            } => {
                if !(1..=150).contains(&topic.trim().chars().count()) || syllabus.len() > 32_000 {
                    return Err(
                        "Enter a topic up to 150 characters and a syllabus up to 32 KB.".into(),
                    );
                }
                if !(1..=100).contains(&target_percent) {
                    return Err("The target score must be between 1 and 100 percent.".into());
                }
                if university_level.is_some_and(|level| ![100, 200, 300, 400, 500, 600].contains(&level)) {
                    return Err("Choose a university level from the list.".into());
                }
                validate_exam_date(exam_date.as_deref())?;
                if let Some(next_images) = images {
                    if next_images.len() > MAX_IMAGES_PER_TARGET
                        || !next_images
                            .iter()
                            .all(|img| attachments::valid_storage_id(&img.id) && bounded(&img.name, 120))
                    {
                        return Err(format!(
                            "Attach up to {MAX_IMAGES_PER_TARGET} valid course images."
                        ));
                    }
                    self.images = next_images;
                }
                self.topic = topic.trim().to_owned();
                self.syllabus = syllabus;
                self.exam_date = exam_date;
                self.target_percent = target_percent;
                self.familiarity = familiarity;
                self.university_level = university_level;
            }
            Action::SetGoal { exam_date, target_percent, preparedness, hours_per_week } => {
                validate_goal(exam_date.as_deref(), target_percent, preparedness, hours_per_week)?;
                if exam_date.is_some() {
                    self.exam_date = exam_date;
                }
                self.target_percent = target_percent;
                self.preparedness = Some(preparedness);
                self.hours_per_week = Some(hours_per_week);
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
                self.roadmap.clear();
                self.concepts = concepts;
                self.activities = activities;
                self.refresh_course_mock();
            }
            Action::PlanRoadmap | Action::Generate { .. } | Action::GenerateAssessment { .. } | Action::ReviewWritten { .. }
            | Action::GenerateFlashcards { .. } | Action::BuildStudyPack { .. } => {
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

    fn course_mock_id(&self) -> Option<String> {
        let opted_in = self.activities.iter().any(|activity| {
            activity.kind == Kind::Exam && activity.mock_concepts.is_empty()
                && activity.id.ends_with("-set_exam")
        });
        let needed = if opted_in {
            1
        } else if self.concepts.iter().any(|concept| !concept.course_exam_questions.is_empty()) {
            COURSE_MOCK_MIN_CONCEPTS
        } else {
            2
        };
        (self.concepts.len() >= needed)
            .then(|| format!("course-mock-{}", self.concepts.last().unwrap().id))
    }

    fn refresh_course_mock(&mut self) -> bool {
        let Some(id) = self.course_mock_id() else {
            return false;
        };
        if self.activities.iter().any(|activity| activity.id == id) {
            return false;
        }
        let mut questions = Vec::new();
        let mut mock_concepts = BTreeMap::new();
        let mut prompts = HashSet::new();
        let mut duration_minutes = 0u16;
        for concept in &self.concepts {
            let Some(exam) = self.activities.iter().find(|activity| {
                activity.concept_id == concept.id
                    && activity.kind == Kind::Exam
                    && activity.mock_concepts.is_empty()
            }) else {
                return false;
            };
            let sources = &concept.course_exam_questions;
            let (sources, separate) = if exam.id.ends_with("-set_exam") {
                let share = CONCEPT_MOCK_SIZE.div_ceil(self.concepts.len());
                (exam.questions.get(..share).unwrap_or_default(), true)
            } else if !sources.is_empty() {
                (sources.as_slice(), true)
            } else if let Some(question) = &concept.course_exam_question {
                (std::slice::from_ref(question), true)
            } else {
                (exam.questions.get(..1).unwrap_or_default(), false)
            };
            if sources.is_empty() {
                return false;
            }
            for (index, source) in sources.iter().enumerate() {
                if !prompts.insert(normalized(&source.prompt)) {
                    return false;
                }
                let mut question = source.clone();
                question.id = if separate && sources.len() == 1 {
                    format!("{}-course", exam.id)
                } else if separate {
                    format!("{}-course-{}", exam.id, index + 1)
                } else {
                    exam.id.clone()
                };
                mock_concepts.insert(question.id.clone(), concept.id);
                questions.push(question);
            }
            let minutes = if sources.len() > 1 {
                // a minute and a half per question
                u16::try_from(sources.len() * 3).unwrap_or(u16::MAX).div_ceil(2)
            } else {
                exam.duration_minutes.unwrap_or(2)
            };
            duration_minutes = duration_minutes.saturating_add(minutes).min(180);
        }
        let has_opted_in_mock = self.activities.iter().any(|activity| activity.id.ends_with("-set_exam"));
        if has_opted_in_mock && questions.len() < CONCEPT_MOCK_SIZE {
            return false;
        }
        self.activities.retain(|activity| {
            activity.mock_concepts.is_empty()
                || self
                    .attempts
                    .iter()
                    .any(|attempt| attempt.activity_id == activity.id)
        });
        self.activities.push(Activity {
            id,
            concept_id: self.concepts[0].id,
            kind: Kind::Exam,
            title: format!("Course mock · {} concepts", self.concepts.len()),
            instructions: format!(
                "You have {duration_minutes} minutes to answer {question_count} questions across your concepts. Feedback appears after submission or when time runs out.",
                question_count = questions.len()
            ),
            format: "mixed".into(),
            allowed_help: false,
            duration_minutes: Some(duration_minutes),
            questions,
            mock_concepts,
        });
        true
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
                || answer.images.len() > MAX_IMAGES_PER_TARGET
                || !answer
                    .images
                    .iter()
                    .all(|img| attachments::valid_storage_id(&img.id) && bounded(&img.name, 120))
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

    /// A concept's mastery, when its next spaced review is due, and how much evidence it has.
    fn concept_review(&self, concept: &Concept, now: OffsetDateTime) -> (MasteryState, Option<OffsetDateTime>, usize) {
        let evidence = self.evidence(concept.id);
        // A diagnostic finds gaps; on its own it never lifts a concept past DEVELOPING (O-007).
        let state = compute_mastery_with_diagnostics(
            concept.id,
            concept.studied,
            &evidence,
            &self.diagnostic_attempts(),
            Vec::new(),
            now,
        );
        let review_at = state.next_review_at.or_else(|| {
            evidence
                .iter()
                .rev()
                .find(|item| item.outcome == Outcome::Correct && item.hints_used == 0)
                .map(|item| item.at + Duration::days(1))
        });
        (state.state, review_at, evidence.len())
    }

    fn view(&self, course: CourseId, title: String, now: OffsetDateTime) -> Value {
        let concepts: Vec<_> = self
            .concepts
            .iter()
            .map(|concept| {
                let (state, review_at, attempts) = self.concept_review(concept, now);
                (concept, state, review_at, attempts)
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
        let exam_in_progress = self.attempts.iter().any(|attempt| attempt.status == Status::InProgress
            && self.activities.iter().any(|activity| activity.id == attempt.activity_id && activity.kind == Kind::Exam));
        let roadmap_view: Vec<_> = self
            .roadmap
            .iter()
            .map(|item| {
                let matched = self
                    .concepts
                    .iter()
                    .find(|c| normalized(&c.title) == normalized(&item.title));
                json!({
                    "title": item.title,
                    "summary": item.summary,
                    "subtopics": item.subtopics,
                    "conceptId": matched.map(|c| c.id),
                    "generated": matched.is_some(),
                })
            })
            .collect();
        let roadmap_generated = roadmap_view
            .iter()
            .filter(|item| item["generated"] == true)
            .count();
        let exam = self.exam_readiness(&concepts, &title, now);
        json!({
            "courseId": course, "title": title, "topic": self.topic, "examDate": self.exam_date,
            "targetPercent": self.target_percent, "targetGrade": grade_for_percent(self.target_percent), "familiarity": self.familiarity, "universityLevel": self.university_level, "syllabus": self.syllabus,
            "preparedness": self.preparedness, "hoursPerWeek": self.hours_per_week,
            "images": self.images,
            "roadmap": roadmap_view,
            "concepts": concepts.iter().map(|(concept, state, review_at, attempts)| json!({
                "id": concept.id, "title": concept.title, "summary": concept.summary,
                "body": concept.body,
                "bodyMath": notes_pdf::body_math(&concept.body).into_iter()
                    .map(|(latex, svg)| json!({ "latex": latex, "svg": svg })).collect::<Vec<_>>(),
                "inlineMath": notes_pdf::inline_math(&concept.body).into_iter()
                    .map(|(latex, svg)| json!({ "latex": latex, "svg": svg })).collect::<Vec<_>>(),
                "formulas": concept.formulas.iter().map(|f| json!({
                    "latex": f.latex,
                    "meaning": f.meaning,
                    "svg": notes_pdf::render_formula_svg(&f.latex),
                })).collect::<Vec<_>>(),
                "example": concept.example,
                "diagrams": concept.diagrams.iter().map(|diagram| json!({ "svg": notes_pdf::render_diagram_svg(diagram) })).collect::<Vec<_>>(),
                "exampleMath": notes_pdf::working_math(&concept.example).into_iter()
                    .map(|(latex, svg)| json!({ "latex": latex, "svg": svg })).collect::<Vec<_>>(),
                "exampleInlineMath": notes_pdf::inline_math_pen(&concept.example).into_iter()
                    .map(|(latex, svg)| json!({ "latex": latex, "svg": svg })).collect::<Vec<_>>(),
                "assessmentOptions": ([Assessment::Quiz, Assessment::Mock]).into_iter()
                    .filter(|kind| !assessment_exists(self, concept.id, *kind))
                    .map(|kind| json!({
                        "kind": if matches!(kind, Assessment::Quiz) { "quiz" } else { "mock" },
                        "count": kind.count(),
                    })).collect::<Vec<_>>(),
                "practiceDirection": PRACTICE_DIRECTION,
                "source": concept.source, "mastery": state, "reviewAt": review_at.map(timestamp), "attemptCount": attempts,
            })).collect::<Vec<_>>(),
            "notesPdfReady": !self.concepts.is_empty(),
            "activities": self.activities.iter().map(|activity| json!({
                "id": activity.id, "kind": activity.kind, "title": activity.title, "instructions": activity.instructions,
                "format": activity.format, "allowedHelp": activity.allowed_help, "durationMinutes": activity.duration_minutes,
                "rubric": activity.questions.iter().filter_map(|question| match &question.key { Key::Rubric(criteria) => Some(criteria), _ => None }).flatten().collect::<Vec<_>>(),
                "questionCount": activity.questions.len(),
                "questions": activity.questions.iter().filter(|_| activity.kind != Kind::Exam || self.attempts.iter().any(|attempt| attempt.activity_id == activity.id))
                    .map(|question| {
                        let submitted = self.attempts.iter().any(|attempt| attempt.activity_id == activity.id && attempt.status != Status::InProgress)
                            && !self.attempts.iter().any(|attempt| attempt.activity_id == activity.id && attempt.status == Status::InProgress);
                        let mut view = json!({
                            "id": question.id, "prompt": question.prompt, "choices": question.choices, "points": question.points,
                            "hasDiagram": question.diagram.is_some(),
                            // D-002: status and checks only; never the key or the checker's answer.
                            "answerStatus": checks::answer_status(question),
                            // Drawings are sent only once an activity is started, to keep each refresh small.
                            "diagramSvg": question.diagram.as_ref()
                                .filter(|_| self.attempts.iter().any(|attempt| attempt.activity_id == activity.id))
                                .and_then(notes_pdf::render_diagram_svg),
                        });
                        if submitted && !exam_in_progress { view["evidence"] = json!(question.evidence); }
                        view
                    }).collect::<Vec<_>>(),
            })).collect::<Vec<_>>(),
            "attempts": self.attempts.iter().map(|attempt| json!({
                "id": attempt.id, "activityId": attempt.activity_id, "status": attempt.status,
                "startedAt": timestamp_at(attempt.started_at), "deadline": attempt.deadline.and_then(timestamp_at),
                "answers": if exam_in_progress && attempt.status != Status::InProgress { Vec::new() } else { attempt.answers.clone() },
                "assisted": attempt.assisted, "score": attempt.score,
                "maxScore": attempt.max_score, "feedback": if exam_in_progress { Vec::new() } else { attempt.feedback.clone() },
            })).collect::<Vec<_>>(),
            "next": next,
            "readiness": {"percent": percent, "covered": covered, "total": concepts.len(),
                "roadmapTotal": self.roadmap.len(), "roadmapGenerated": roadmap_generated,
                "targetPercent": self.target_percent, "familiarity": self.familiarity, "universityLevel": self.university_level, "examDate": self.exam_date,
                "preparedness": self.preparedness, "hoursPerWeek": self.hours_per_week,
                "exam": exam},
        })
    }

    /// D-001: the P-001 rule over the course's topics. Each study guide counts with its mastery;
    /// each roadmap topic without a guide yet counts as not started. Weights are equal, since
    /// Dev Mode has no past-paper mark shares.
    fn exam_readiness(
        &self,
        concepts: &[(&Concept, MasteryState, Option<OffsetDateTime>, usize)],
        title: &str,
        now: OffsetDateTime,
    ) -> Value {
        let mut topics: Vec<_> = concepts
            .iter()
            .map(|(concept, state, _, _)| readiness::ReadinessConcept {
                concept_id: Some(concept.id),
                name: concept.title.clone(),
                weight: 1.0,
                state: *state,
            })
            .collect();
        topics.extend(
            self.roadmap
                .iter()
                .filter(|item| {
                    !self
                        .concepts
                        .iter()
                        .any(|c| normalized(&c.title) == normalized(&item.title))
                })
                .map(|item| readiness::ReadinessConcept {
                    concept_id: None,
                    name: item.title.clone(),
                    weight: 1.0,
                    state: MasteryState::Unknown,
                }),
        );
        let studied = concepts
            .iter()
            .filter(|(concept, _, _, attempts)| concept.studied || *attempts > 0)
            .count();
        let exam = self
            .exam_date
            .as_deref()
            .and_then(|date| Date::parse(date, format_description!("[year]-[month]-[day]")).ok());
        let result = readiness::exam_readiness(exam, &topics, now.date());
        let line = readiness::readiness_line(title, &result);
        let mut value = serde_json::to_value(result).unwrap_or(Value::Null);
        value["line"] = json!(line);
        value["coverage"] = json!({"studied": studied, "total": topics.len()});
        value
    }

    fn next_ungenerated_roadmap(&self) -> Option<(usize, &RoadmapItem)> {
        self.roadmap.iter().enumerate().find(|(_, item)| {
            !self
                .concepts
                .iter()
                .any(|c| normalized(&c.title) == normalized(&item.title))
        })
    }

    fn next(
        &self,
        concepts: &[(&Concept, MasteryState, Option<OffsetDateTime>, usize)],
        now: OffsetDateTime,
    ) -> Value {
        let find_activity = |id, kind| {
            self.activities.iter().find(|activity| {
                activity.concept_id == id
                    && activity.kind == kind
                    && activity.mock_concepts.is_empty()
            })
        };
        let recommendation = |title: String, description, concept, activity: Option<&Activity>| json!({"title": title, "description": description, "conceptId": concept, "activityId": activity.map(|activity| activity.id.as_str())});
        if concepts.is_empty()
            && let Some((index, item)) = self.next_ungenerated_roadmap()
        {
            return json!({
                "title": format!("Generate Chapter {} · {}", index + 1, item.title),
                "description": item.summary,
                "conceptId": Value::Null,
                "activityId": Value::Null,
                "roadmapSubtopic": item.title,
            });
        }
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
                if activity.is_none() {
                    continue;
                }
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
        if let Some((index, item)) = self.next_ungenerated_roadmap() {
            return json!({
                "title": format!("Generate Chapter {} · {}", index + 1, item.title),
                "description": item.summary,
                "conceptId": Value::Null,
                "activityId": Value::Null,
                "roadmapSubtopic": item.title,
            });
        }
        let uncompleted = |activity: &&Activity| {
            !self.attempts.iter().any(|attempt| {
                activity.id == attempt.activity_id && attempt.status != Status::InProgress
            })
        };
        let course_mock = self.course_mock_id().and_then(|id| {
            self.activities
                .iter()
                .filter(uncompleted)
                .find(|activity| activity.id == id)
        });
        if let Some(exam) = course_mock.or_else(|| {
            self.activities
                .iter()
                .filter(uncompleted)
                .find(|activity| activity.kind == Kind::Exam && activity.mock_concepts.is_empty())
        }) {
            return recommendation(
                exam.title.clone(),
                "Check your readiness under the time limit.",
                exam.mock_concepts.is_empty().then_some(exam.concept_id),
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

    /// Attempts at a diagnostic: they only steer the plan, so their evaluation is capped at DEVELOPING.
    fn diagnostic_attempts(&self) -> Vec<AttemptId> {
        self.attempts
            .iter()
            .filter(|attempt| {
                self.activities.iter().any(|activity| {
                    activity.id == attempt.activity_id && activity.kind == Kind::Diagnostic
                })
            })
            .map(|attempt| attempt.id)
            .collect()
    }

    fn evidence(&self, concept: ConceptId) -> Vec<EvidenceAttempt> {
        let mut evidence: Vec<_> = self
            .attempts
            .iter()
            .filter_map(|attempt| {
                if attempt.assisted {
                    return None;
                }
                let activity = self
                    .activities
                    .iter()
                    .find(|activity| activity.id == attempt.activity_id)?;
                let score = attempt.score?;
                let at = OffsetDateTime::from_unix_timestamp(attempt.submitted_at?).ok()?;
                let (score, max_score, variant_group) = if activity.mock_concepts.is_empty() {
                    if activity.concept_id != concept {
                        return None;
                    }
                    (score, attempt.max_score, activity.id.clone())
                } else {
                    let mut items = attempt.feedback.iter().filter(|item| {
                        activity.mock_concepts.get(&item.question_id) == Some(&concept)
                    });
                    let first = items.next()?;
                    let (score, max_score) = items.fold(
                        (first.points, first.max_points),
                        |(score, max_score), item| {
                            (score + item.points, max_score + item.max_points)
                        },
                    );
                    (score, max_score, first.question_id.clone())
                };
                let outcome = if score == max_score {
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
                    variant_group,
                    is_transfer: matches!(activity.kind, Kind::Quiz | Kind::Review | Kind::Exam),
                    at,
                })
            })
            .collect();
        evidence.sort_by_key(|item| item.at);
        evidence
    }
}

/// Keyboard and copy-paste artefacts that never change an answer: zero-width
/// marks, fullwidth ASCII and the Unicode minus.
pub(crate) fn clean_typing(text: &str) -> String {
    text.chars()
        .filter(|c| !matches!(c, '\u{200b}'..='\u{200d}' | '\u{2060}' | '\u{feff}'))
        .map(|c| match c {
            '\u{ff01}'..='\u{ff5e}' => char::from_u32(c as u32 - 0xfee0).unwrap_or(c),
            '\u{2212}' => '-',
            _ => c,
        })
        .collect()
}

/// Compares a typed answer with an exact or numeric key.
fn typed_answer_matches(key: &Key, text: &str) -> bool {
    let cleaned = clean_typing(text);
    let text = cleaned.trim();
    match key {
        Key::Exact(expected) => text.eq_ignore_ascii_case(clean_typing(expected).trim()),
        Key::Number(expected) => text
            .parse::<f64>()
            .is_ok_and(|actual| (actual - expected).abs() <= 0.00001),
        _ => false,
    }
}

fn grade(attempt: &mut Attempt, activity: &Activity, status: Status, now: OffsetDateTime) {
    attempt.feedback = activity
        .questions
        .iter()
        .map(|question| {
            let found_answer = attempt
                .answers
                .iter()
                .find(|answer| answer.question_id == question.id);
            let text = found_answer.map_or("", |answer| answer.text.trim());
            let has_images = found_answer.is_some_and(|answer| !answer.images.is_empty());
            let verdict = match &question.key {
                Key::Exact(_) | Key::Number(_) => {
                    if typed_answer_matches(&question.key, text) {
                        Verdict::Correct
                    } else {
                        Verdict::Incorrect
                    }
                }
                Key::Rubric(_) if !text.is_empty() || has_images => Verdict::NeedsReview,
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

fn validate_exam_date(exam_date: Option<&str>) -> StudyResult<()> {
    if let Some(date) = exam_date {
        Date::parse(date, format_description!("[year]-[month]-[day]")).map_err(|_| "Use a valid exam date.")?;
    }
    Ok(())
}

/// The one check for a goal setup, shared by the chat's `propose_setup` tool and the `SetGoal` action.
pub fn validate_goal(exam_date: Option<&str>, target_percent: u8, preparedness: u8, hours_per_week: u8) -> StudyResult<()> {
    if !(1..=100).contains(&target_percent) {
        return Err("The target score must be between 1 and 100 percent.".into());
    }
    if !(1..=5).contains(&preparedness) {
        return Err("Preparedness must be between 1 and 5.".into());
    }
    if !(1..=80).contains(&hours_per_week) {
        return Err("Study hours must be between 1 and 80 a week.".into());
    }
    validate_exam_date(exam_date).map_err(|_| "Use a valid exam date (YYYY-MM-DD).".into())
}

/// The UNILAG letter grade a percentage earns. Shown beside a target, never stored.
pub fn grade_for_percent(percent: u8) -> &'static str {
    match percent {
        70.. => "A",
        60..=69 => "B",
        50..=59 => "C",
        45..=49 => "D",
        40..=44 => "E",
        _ => "F",
    }
}

/// What the chat agent may read about a course: its course, goal and readiness, without notes or questions. Reads
/// only; nothing is written.
pub fn chat_snapshot(workspace: &Workspace, course_id: CourseId) -> StudyResult<Value> {
    let course = workspace.course(course_id)?;
    let mut study = read(&workspace.connection()?, course_id, course.title.clone())?;
    let now = OffsetDateTime::now_utc();
    study.expire(now);
    let view = study.view(course_id, course.title, now);
    let mut snapshot = json!({
        "courseId": course_id,
        "course": {
            "topic": study.topic,
            "examDate": study.exam_date,
            "targetPercent": study.target_percent,
            "roadmap": study.roadmap.iter().map(|item| item.title.as_str()).collect::<Vec<_>>(),
            "concepts": study.concepts.iter().map(|concept| concept.title.as_str()).collect::<Vec<_>>(),
        },
        "goal": {
            "examDate": study.exam_date,
            "targetPercent": study.target_percent,
            "targetGrade": grade_for_percent(study.target_percent),
            "preparedness": study.preparedness,
            "hoursPerWeek": study.hours_per_week,
        },
        "readiness": view["readiness"],
        // Titles and sizes only: the agent can scope a diagnostic, never see its questions.
        "diagnostics": study.diagnostics().map(|(activity, concept)| json!({
            "concept": concept.title, "questions": activity.questions.len(), "taken": study.taken(&activity.id),
        })).collect::<Vec<_>>(),
    });
    // K-006: where the learner stands and the week plan, for `show_plan`.
    snapshot["plan"] = crate::plan::plan_view(workspace, course_id)?;
    Ok(snapshot)
}

/// What the week plan reads about a course (K-006): the goal, the readiness percent the study view already shows,
/// whether any graded work exists, and each topic with its mastery and weight. Reads only.
pub struct PlanSource {
    pub exam_date: Option<String>,
    pub target_percent: u8,
    pub preparedness: Option<u8>,
    pub hours_per_week: Option<u8>,
    pub readiness_percent: u8,
    pub graded: bool,
    /// (title, mastery, weight). Roadmap items in order, weighted 1 + their subtopic count, then concepts the roadmap
    /// does not name, weighted 1. A roadmap item with no concept yet is `Unknown`.
    pub topics: Vec<(String, MasteryState, u32)>,
}

pub fn plan_source(workspace: &Workspace, course_id: CourseId) -> StudyResult<PlanSource> {
    let course = workspace.course(course_id)?;
    let mut study = read(&workspace.connection()?, course_id, course.title.clone())?;
    let now = OffsetDateTime::now_utc();
    study.expire(now);
    let view = study.view(course_id, course.title, now);
    let concepts: Vec<(String, MasteryState, u64)> = view["concepts"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default()
        .iter()
        .map(|concept| {
            let state = serde_json::from_value(concept["mastery"].clone()).unwrap_or(MasteryState::Unknown);
            (concept["title"].as_str().unwrap_or_default().to_owned(), state, concept["attemptCount"].as_u64().unwrap_or(0))
        })
        .collect();
    let mut topics: Vec<(String, MasteryState, u32)> = study
        .roadmap
        .iter()
        .map(|item| {
            let state = concepts
                .iter()
                .find(|(title, _, _)| normalized(title) == normalized(&item.title))
                .map_or(MasteryState::Unknown, |(_, state, _)| *state);
            (item.title.clone(), state, 1 + u32::try_from(item.subtopics.len()).unwrap_or(u32::MAX - 1))
        })
        .collect();
    for (title, state, _) in &concepts {
        if !study.roadmap.iter().any(|item| normalized(&item.title) == normalized(title)) {
            topics.push((title.clone(), *state, 1));
        }
    }
    Ok(PlanSource {
        exam_date: study.exam_date.clone(),
        target_percent: study.target_percent,
        preparedness: study.preparedness,
        hours_per_week: study.hours_per_week,
        // As the Readiness pane does: the exam score when there is one, so the chat and the pane never disagree.
        readiness_percent: view["readiness"]["exam"]["percent"]
            .as_u64()
            .or_else(|| view["readiness"]["percent"].as_u64())
            .map_or(0, |percent| u8::try_from(percent.min(100)).unwrap_or(100)),
        graded: concepts.iter().any(|(_, _, attempts)| *attempts > 0),
        topics,
    })
}

/// One question of a chat diagnostic (K-005): where it lives in the study record, never its content.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiagnosticItem {
    pub activity_id: String,
    pub attempt_id: AttemptId,
    pub question_id: String,
    pub concept: String,
}

/// A diagnostic answer marked by `grade`, the function Submit uses. Read only once the question is answered.
#[derive(Clone, Debug)]
pub struct Marked {
    pub correct: bool,
    pub verdict: String,
    pub expected: Value,
    pub explanation: String,
    pub prompt: String,
    pub answer: String,
}

impl Study {
    /// Each concept's diagnostic, in roadmap order (concepts are generated in roadmap order).
    fn diagnostics(&self) -> impl Iterator<Item = (&Activity, &Concept)> {
        self.concepts.iter().filter_map(|concept| {
            self.activities
                .iter()
                .find(|a| a.concept_id == concept.id && a.kind == Kind::Diagnostic && a.mock_concepts.is_empty())
                .filter(|a| !a.questions.is_empty())
                .map(|activity| (activity, concept))
        })
    }

    fn exam_running(&self, now: i64) -> bool {
        self.attempts.iter().any(|attempt| {
            attempt.status == Status::InProgress
                && attempt.deadline.is_some_and(|deadline| now < deadline)
                && self.activities.iter().any(|a| a.id == attempt.activity_id && a.kind == Kind::Exam)
        })
    }

    fn taken(&self, activity_id: &str) -> bool {
        self.attempts.iter().any(|attempt| attempt.activity_id == activity_id && attempt.status != Status::InProgress)
    }
}

/// The diagnostics a chat proposal covers, as (activity id, concept title): the named concepts in roadmap order, or
/// by default every diagnostic not yet taken. Reads only.
pub fn diagnostic_scope(
    workspace: &Workspace,
    course_id: CourseId,
    concepts: Option<&[String]>,
) -> StudyResult<Vec<(String, String)>> {
    let study = read(&workspace.connection()?, course_id, workspace.course(course_id)?.title)?;
    scope_of(&study, concepts)
}

fn scope_of(study: &Study, concepts: Option<&[String]>) -> StudyResult<Vec<(String, String)>> {
    let scope: Vec<(String, String)> = match concepts {
        Some(names) => {
            if names.is_empty() {
                return Err("Name at least one concept, or leave the concepts out.".into());
            }
            if let Some(unknown) = names.iter().find(|name| {
                !study.diagnostics().any(|(_, concept)| normalized(&concept.title) == normalized(name))
            }) {
                return Err(format!("This course has no diagnostic for \"{unknown}\"."));
            }
            study
                .diagnostics()
                .filter(|(_, concept)| names.iter().any(|name| normalized(name) == normalized(&concept.title)))
                .map(|(activity, concept)| (activity.id.clone(), concept.title.clone()))
                .collect()
        }
        None => study
            .diagnostics()
            .filter(|(activity, _)| !study.taken(&activity.id))
            .map(|(activity, concept)| (activity.id.clone(), concept.title.clone()))
            .collect(),
    };
    if scope.is_empty() {
        return Err("There is no diagnostic left to take in this course.".into());
    }
    Ok(scope)
}

/// Starts each diagnostic through `Action::Start` (an open attempt is reused) and lists its questions in order.
pub fn start_diagnostic(workspace: &Workspace, course_id: CourseId, activity_ids: &[String]) -> StudyResult<Vec<DiagnosticItem>> {
    let mut items = Vec::new();
    with_study(workspace, course_id, |study, now| {
        for activity_id in activity_ids {
            let activity = study
                .activities
                .iter()
                .find(|a| &a.id == activity_id && a.kind == Kind::Diagnostic)
                .ok_or("That diagnostic is no longer available.")?;
            let concept = study
                .concepts
                .iter()
                .find(|c| c.id == activity.concept_id)
                .map_or_else(String::new, |c| c.title.clone());
            let question_ids: Vec<String> = activity.questions.iter().map(|q| q.id.clone()).collect();
            study.apply(Action::Start { activity_id: activity_id.clone() }, now)?;
            let attempt = study
                .attempts
                .iter()
                .find(|a| &a.activity_id == activity_id && a.status == Status::InProgress)
                .ok_or("That diagnostic could not be started.")?;
            items.extend(question_ids.into_iter().map(|question_id| DiagnosticItem {
                activity_id: activity_id.clone(),
                attempt_id: attempt.id,
                question_id,
                concept: concept.clone(),
            }));
        }
        Ok(true)
    })?;
    Ok(items)
}

/// What the learner sees of one diagnostic question: no key, no feedback.
pub fn diagnostic_question(workspace: &Workspace, course_id: CourseId, item: &DiagnosticItem) -> StudyResult<Value> {
    let study = read(&workspace.connection()?, course_id, workspace.course(course_id)?.title)?;
    let question = study
        .activities
        .iter()
        .find(|a| a.id == item.activity_id)
        .and_then(|a| a.questions.iter().find(|q| q.id == item.question_id))
        .ok_or("That diagnostic question is no longer available.")?;
    let kind = match (&question.key, question.choices.is_empty()) {
        (_, false) => "choice",
        (Key::Exact(_), true) => "text",
        (Key::Number(_), true) => "number",
        (Key::Rubric(_), true) => "written",
        (Key::SqlQuery, true) => "sql",
    };
    Ok(json!({
        "concept": item.concept,
        "prompt": question.prompt,
        "options": (!question.choices.is_empty()).then_some(&question.choices),
        "kind": kind,
    }))
}

/// Saves one diagnostic answer through `SaveAnswers` (or `Submit` when it is the activity's last question, so mastery
/// updates as it does today) and marks it with `grade`. The answer joins the attempt's saved answers.
pub fn answer_diagnostic(
    workspace: &Workspace,
    course_id: CourseId,
    item: &DiagnosticItem,
    text: &str,
    last: bool,
) -> StudyResult<Marked> {
    let mut marked = None;
    with_study(workspace, course_id, |study, now| {
        let attempt = study
            .attempts
            .iter()
            .find(|a| a.id == item.attempt_id && a.activity_id == item.activity_id)
            .ok_or("That diagnostic could not be found.")?;
        if attempt.status != Status::InProgress {
            return Err("This diagnostic is already finished.".into());
        }
        let mut answers: Vec<Answer> =
            attempt.answers.iter().filter(|a| a.question_id != item.question_id).cloned().collect();
        answers.push(Answer { question_id: item.question_id.clone(), text: text.to_owned(), images: Vec::new() });
        let action = if last {
            Action::Submit { attempt_id: item.attempt_id, answers, assisted: false }
        } else {
            Action::SaveAnswers { attempt_id: item.attempt_id, answers, assisted: false }
        };
        study.apply(action, now)?;
        let attempt = study.attempts.iter().find(|a| a.id == item.attempt_id).ok_or("That diagnostic could not be found.")?;
        let activity = study.activities.iter().find(|a| a.id == item.activity_id).ok_or("That diagnostic could not be found.")?;
        let feedback = if last {
            attempt.feedback.clone()
        } else {
            // Not yet submitted: mark a copy with the same grader, leaving the stored attempt in progress.
            let mut copy = attempt.clone();
            grade(&mut copy, activity, Status::Submitted, now);
            copy.feedback
        };
        let item_feedback = feedback.iter().find(|f| f.question_id == item.question_id).ok_or("That question could not be marked.")?;
        let question = activity.questions.iter().find(|q| q.id == item.question_id).ok_or("That question could not be marked.")?;
        marked = Some(Marked {
            correct: item_feedback.verdict == Verdict::Correct,
            verdict: serde_json::to_value(item_feedback.verdict).ok().and_then(|v| v.as_str().map(str::to_owned)).unwrap_or_default(),
            expected: match &question.key {
                Key::Exact(expected) => json!(expected),
                Key::Number(expected) => json!(expected),
                Key::Rubric(criteria) => json!(criteria.join("; ")),
                Key::SqlQuery => Value::Null,
            },
            explanation: question.feedback.clone(),
            prompt: question.prompt.clone(),
            answer: text.to_owned(),
        });
        Ok(true)
    })?;
    marked.ok_or_else(|| "That question could not be marked.".into())
}

/// The activity a chat session (K-007) would run: practice on a topic, or a mock (the topic's concept mock, or the
/// course mock when no topic is given). Reads only.
#[derive(Clone, Debug, PartialEq)]
pub struct SessionTarget {
    pub activity_id: String,
    pub title: String,
    /// The concept's title; None for the course mock.
    pub topic: Option<String>,
    pub minutes: Option<u16>,
}

/// Resolves `kind` ("practice" or "mock") and an optional topic to the activity it runs. A topic must name one of the
/// course's concepts; practice needs one. A mock with a recorded result cannot be taken again (Start refuses it).
pub fn session_target(workspace: &Workspace, course_id: CourseId, kind: &str, topic: Option<&str>) -> StudyResult<SessionTarget> {
    let mut study = read(&workspace.connection()?, course_id, workspace.course(course_id)?.title)?;
    study.refresh_course_mock();
    let concept = match topic.map(str::trim).filter(|t| !t.is_empty()) {
        Some(name) => Some(
            study
                .concepts
                .iter()
                .find(|c| normalized(&c.title) == normalized(name))
                .ok_or_else(|| format!("This course has no topic called \"{name}\"."))?,
        ),
        None => None,
    };
    let activity = match (kind, concept) {
        ("practice", None) => return Err("Name a topic to practise.".into()),
        ("practice", Some(concept)) => study
            .activities
            .iter()
            .find(|a| a.concept_id == concept.id && a.kind == Kind::Practice && !a.questions.is_empty())
            .ok_or_else(|| format!("\"{}\" has no practice questions yet.", concept.title))?,
        ("mock", Some(concept)) => study
            .activities
            .iter()
            .find(|a| a.concept_id == concept.id && a.kind == Kind::Exam && a.mock_concepts.is_empty() && !a.questions.is_empty())
            .ok_or_else(|| format!("\"{}\" has no mock yet.", concept.title))?,
        ("mock", None) => study
            .course_mock_id()
            .and_then(|id| study.activities.iter().find(|a| a.id == id))
            .ok_or("This course has no course mock yet.")?,
        _ => return Err("A session is today's session, practice or a mock.".into()),
    };
    if activity.kind == Kind::Exam && study.attempts.iter().any(|a| a.activity_id == activity.id && a.status != Status::InProgress) {
        return Err("You have already taken this mock.".into());
    }
    Ok(SessionTarget {
        activity_id: activity.id.clone(),
        title: activity.title.clone(),
        topic: concept.map(|c| c.title.clone()),
        minutes: activity.duration_minutes,
    })
}

/// Starts one activity through `Action::Start` (an open attempt is reused) and lists its questions in order, with the
/// attempt's deadline (unix seconds) when it is timed.
pub fn start_session(
    workspace: &Workspace,
    course_id: CourseId,
    activity_id: &str,
) -> StudyResult<(Vec<DiagnosticItem>, Option<i64>)> {
    let mut started = (Vec::new(), None);
    with_study(workspace, course_id, |study, now| {
        let activity = study
            .activities
            .iter()
            .find(|a| a.id == activity_id && matches!(a.kind, Kind::Practice | Kind::Quiz | Kind::Exam))
            .ok_or("That activity is no longer available.")?;
        let question_ids: Vec<(String, String)> = activity
            .questions
            .iter()
            .map(|q| {
                let concept = activity.mock_concepts.get(&q.id).copied().unwrap_or(activity.concept_id);
                let title = study.concepts.iter().find(|c| c.id == concept).map_or_else(String::new, |c| c.title.clone());
                (q.id.clone(), title)
            })
            .collect();
        study.apply(Action::Start { activity_id: activity_id.to_owned() }, now)?;
        let attempt = study
            .attempts
            .iter()
            .find(|a| a.activity_id == activity_id && a.status == Status::InProgress)
            .ok_or("That activity could not be started.")?;
        started.0 = question_ids
            .into_iter()
            .map(|(question_id, concept)| DiagnosticItem {
                activity_id: activity_id.to_owned(),
                attempt_id: attempt.id,
                question_id,
                concept,
            })
            .collect();
        started.1 = attempt.deadline;
        Ok(true)
    })?;
    Ok(started)
}

/// Whether the attempt is still open, after the deadline rule has run (a timed-out attempt is graded and closed).
pub fn attempt_open(workspace: &Workspace, course_id: CourseId, attempt_id: AttemptId) -> StudyResult<bool> {
    let mut open = false;
    with_study(workspace, course_id, |study, _| {
        open = study.attempts.iter().any(|a| a.id == attempt_id && a.status == Status::InProgress);
        Ok(false)
    })?;
    Ok(open)
}

/// Marks an attempt as assisted when the study agent helped during it; false when it is no longer in progress. This is
/// not `Action::SaveAnswers`: that carries the learner's own statement, which activities without allowed help refuse.
pub fn mark_assisted(workspace: &Workspace, course_id: CourseId, attempt_id: AttemptId) -> StudyResult<bool> {
    let mut open = false;
    with_study(workspace, course_id, |study, _| {
        let attempt = study.attempts.iter_mut().find(|a| a.id == attempt_id && a.status == Status::InProgress);
        open = attempt.is_some();
        Ok(attempt.is_some_and(|attempt| !std::mem::replace(&mut attempt.assisted, true)))
    })?;
    Ok(open)
}

/// Whether any of the items' attempts was already marked as assisted. Reads only.
pub fn any_assisted(workspace: &Workspace, course_id: CourseId, items: &[DiagnosticItem]) -> StudyResult<bool> {
    let study = read(&workspace.connection()?, course_id, workspace.course(course_id)?.title)?;
    Ok(study.attempts.iter().any(|a| a.assisted && items.iter().any(|item| item.attempt_id == a.id)))
}

/// The title of a course with a mock exam under way, wherever it was started. The deadline is compared here, so an
/// attempt whose time is up does not count even before anything has closed it. A record that cannot be read fails only
/// for `chatting`, the course the learner is in; another course's is logged and passed over, so one damaged record
/// does not shut every conversation. Reads only.
pub fn running_mock(workspace: &Workspace, chatting: Option<CourseId>) -> StudyResult<Option<String>> {
    running_mock_inner(workspace, chatting)
}

pub(crate) fn running_mock_strict(connection: &Connection) -> StudyResult<bool> {
    let mut statement = connection.prepare("SELECT course_id FROM desktop_study").map_err(storage)?;
    let ids = statement.query_map([], |row| row.get::<_, String>(0)).map_err(storage)?;
    let now = OffsetDateTime::now_utc().unix_timestamp();
    for id in ids {
        let id = serde_json::from_value::<CourseId>(Value::String(id.map_err(storage)?))
            .map_err(|_| "Could not check whether a mock exam is running.")?;
        let study = read(connection, id, String::new())
            .map_err(|_| "Could not check whether a mock exam is running.")?;
        if study.exam_running(now) { return Ok(true); }
    }
    Ok(false)
}

fn running_mock_inner(workspace: &Workspace, chatting: Option<CourseId>) -> StudyResult<Option<String>> {
    let connection = workspace.connection()?;
    let mut statement = connection.prepare("SELECT course_id FROM desktop_study").map_err(storage)?;
    let ids = statement.query_map([], |row| row.get::<_, String>(0)).map_err(storage)?;
    let now = OffsetDateTime::now_utc().unix_timestamp();
    for id in ids {
        let Ok(id) = serde_json::from_value::<CourseId>(Value::String(id.map_err(storage)?)) else {
            continue;
        };
        let running = read(&connection, id, String::new()).and_then(|study| {
            if study.exam_running(now) { workspace.course(id).map(|course| Some(course.title)) } else { Ok(None) }
        });
        match running {
            Ok(None) => {}
            Ok(title) => return Ok(title),
            Err(error) if chatting == Some(id) => return Err(error),
            Err(error) => eprintln!("tutorio study {id} could not be checked for a running mock: {error}"),
        }
    }
    Ok(None)
}

/// The stored marks of a closed attempt, one per item, as Submit or the deadline graded them.
pub fn closed_marks(workspace: &Workspace, course_id: CourseId, items: &[DiagnosticItem], answers: &[String]) -> StudyResult<Vec<Marked>> {
    let study = read(&workspace.connection()?, course_id, workspace.course(course_id)?.title)?;
    items
        .iter()
        .enumerate()
        .map(|(index, item)| {
            let attempt = study.attempts.iter().find(|a| a.id == item.attempt_id).ok_or("That attempt could not be found.")?;
            let activity = study.activities.iter().find(|a| a.id == item.activity_id).ok_or("That activity could not be found.")?;
            let question = activity.questions.iter().find(|q| q.id == item.question_id).ok_or("That question could not be marked.")?;
            let feedback = attempt.feedback.iter().find(|f| f.question_id == item.question_id);
            Ok(Marked {
                correct: feedback.is_some_and(|f| f.verdict == Verdict::Correct),
                verdict: feedback
                    .and_then(|f| serde_json::to_value(f.verdict).ok())
                    .and_then(|v| v.as_str().map(str::to_owned))
                    .unwrap_or_default(),
                expected: match &question.key {
                    Key::Exact(expected) => json!(expected),
                    Key::Number(expected) => json!(expected),
                    Key::Rubric(criteria) => json!(criteria.join("; ")),
                    Key::SqlQuery => Value::Null,
                },
                explanation: question.feedback.clone(),
                prompt: question.prompt.clone(),
                answer: answers.get(index).cloned().unwrap_or_default(),
            })
        })
        .collect()
}

/// The display form of a stored deadline, as the study view shows it.
pub fn deadline_text(at: i64) -> Option<String> {
    timestamp_at(at)
}

/// Test fixture: moves an open attempt's deadline into the past, as if its time ran out.
#[cfg(test)]
pub fn run_out_of_time(workspace: &Workspace, course_id: CourseId, attempt_id: AttemptId) -> StudyResult<()> {
    with_study(workspace, course_id, |study, now| {
        let attempt = study.attempts.iter_mut().find(|a| a.id == attempt_id).ok_or("no attempt")?;
        attempt.deadline = Some(now.unix_timestamp() - 1);
        Ok(true)
    })?;
    Ok(())
}

/// Test fixture: loads the Statistics pilot and gives the first concept's diagnostic `extra` more choice questions,
/// each with its own prompt, options, key and feedback ("Extra prompt N", key "Extra key N").
#[cfg(test)]
pub fn load_pilot_with_longer_diagnostic(workspace: &Workspace, course_id: CourseId, extra: usize) -> StudyResult<()> {
    change(workspace, course_id, Some(Action::LoadPilot { subject: Subject::Statistics }))?;
    lengthen_activity(workspace, course_id, "interval-diagnostic", extra)
}

/// Test fixture: gives `activity_id` `extra` more choice questions, as `load_pilot_with_longer_diagnostic` does.
#[cfg(test)]
pub fn lengthen_activity(workspace: &Workspace, course_id: CourseId, activity_id: &str, extra: usize) -> StudyResult<()> {
    with_study(workspace, course_id, |study, _| {
        let activity = study.activities.iter_mut().find(|a| a.id == activity_id).ok_or("no such pilot activity")?;
        for n in 2..extra + 2 {
            activity.questions.push(Question {
                id: format!("q{n}"),
                prompt: format!("Extra prompt {n}"),
                choices: vec![format!("Extra decoy {n}"), format!("Extra key {n}")],
                points: 1,
                key: Key::Exact(format!("Extra key {n}")),
                feedback: format!("Extra explanation {n}"),
                diagram: None,
                evidence: Vec::new(),
                check: None,
            });
        }
        Ok(true)
    })?;
    Ok(())
}

pub fn init(connection: &Connection) -> StudyResult<()> {
    connection.execute_batch(
        "CREATE TABLE IF NOT EXISTS desktop_study (course_id TEXT PRIMARY KEY, document TEXT NOT NULL);",
    ).map_err(storage)?;
    flashcards::init(connection)?;
    reminders::init(connection)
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

/// Every course's saved study, skipping rows that no longer parse, with timed-out attempts expired.
fn stored_studies(connection: &Connection, now: OffsetDateTime) -> StudyResult<Vec<(CourseId, Study)>> {
    let mut statement = connection
        .prepare("SELECT course_id, document FROM desktop_study")
        .map_err(storage)?;
    let rows = statement
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(storage)?;
    let mut studies = Vec::new();
    for row in rows {
        let (id, document) = row.map_err(storage)?;
        let Ok(id) = serde_json::from_value::<CourseId>(Value::String(id)) else {
            continue;
        };
        let Ok(mut study) = serde_json::from_str::<Study>(&document) else {
            continue;
        };
        study.roadmap = compact_legacy_roadmap(study.roadmap);
        study.expire(now);
        studies.push((id, study));
    }
    Ok(studies)
}

pub fn today_views(workspace: &Workspace) -> StudyResult<Vec<Value>> {
    let connection = workspace.connection()?;
    let now = OffsetDateTime::now_utc();
    let mut views = Vec::new();
    for (id, study) in stored_studies(&connection, now)? {
        let mut view = study.view(id, study.topic.clone(), now);
        let reviews = view["concepts"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|concept| concept["reviewAt"].as_str())
            .collect::<Vec<_>>();
        let reviewed = json!(reviews);
        views.push(json!({"courseId":id,"next":view["next"].take(),"reviewAt":reviewed,
            "conceptCount":study.concepts.len(),"active":!study.concepts.is_empty() || !study.activities.is_empty(),
            "examDate":study.exam_date,"readiness":view["readiness"]["exam"].take()}));
    }
    Ok(views)
}

/// Today's reminders (D-003) from the local workspace, minus the ones the student dismissed.
/// `utc_offset_minutes` is the device's offset, so "today" and the streak follow the student's calendar.
pub fn today_reminders(workspace: &Workspace, utc_offset_minutes: i32) -> StudyResult<Vec<Value>> {
    let connection = workspace.connection()?;
    let now = OffsetDateTime::now_utc();
    let offset = UtcOffset::from_whole_seconds(utc_offset_minutes.saturating_mul(60)).unwrap_or(UtcOffset::UTC);
    reminders_at(workspace, &connection, now, offset)
}

fn reminders_at(
    workspace: &Workspace,
    connection: &Connection,
    now: OffsetDateTime,
    offset: UtcOffset,
) -> StudyResult<Vec<Value>> {
    let mut input = reminders::Input {
        today: reminders::local_day(now, offset),
        due_reviews: Vec::new(),
        exams: Vec::new(),
        due_decks: Vec::new(),
        study_days: BTreeSet::new(),
    };
    for (id, study) in stored_studies(connection, now)? {
        let course_title = workspace.course(id).map(|course| course.title).unwrap_or_else(|_| study.topic.clone());
        let concepts = study
            .concepts
            .iter()
            .filter(|concept| matches!(study.concept_review(concept, now).1, Some(at) if at <= now))
            .map(|concept| concept.title.clone())
            .collect();
        input.due_reviews.push(reminders::DueReviews { course_id: id.to_string(), course_title: course_title.clone(), concepts });
        if let Some(date) = study.exam_date.as_deref()
            .and_then(|date| Date::parse(date, format_description!("[year]-[month]-[day]")).ok())
        {
            input.exams.push(reminders::Exam { course_id: id.to_string(), course_title, date });
        }
        input.study_days.extend(
            study.attempts.iter()
                .filter_map(|attempt| attempt.submitted_at)
                .filter_map(|at| OffsetDateTime::from_unix_timestamp(at).ok())
                .map(|at| reminders::local_day(at, offset)),
        );
        for deck in flashcards::decks(connection, &id.to_string(), now)? {
            input.due_decks.push(reminders::DueDeck {
                course_id: id.to_string(),
                concept_id: deck["concept_id"].as_str().unwrap_or_default().to_string(),
                count: deck["due"].as_u64().unwrap_or(0) as u32,
            });
        }
    }
    input.study_days.extend(
        reminders::flashcard_review_times(connection)?
            .into_iter()
            .filter_map(|at| OffsetDateTime::from_unix_timestamp(at).ok())
            .map(|at| reminders::local_day(at, offset)),
    );
    let dismissed = reminders::dismissed(connection)?;
    Ok(reminders::collect(&input)
        .into_iter()
        .filter(|reminder| !dismissed.contains(&reminder.id))
        .map(|reminder| json!(reminder))
        .collect())
}

pub fn dismiss_reminder(workspace: &Workspace, id: &str) -> StudyResult<()> {
    let connection = workspace.connection()?;
    reminders::dismiss(&connection, id, OffsetDateTime::now_utc())
}

pub struct GenerationContext {
    pub topic: String,
    pub syllabus: String,
    pub existing_titles: Vec<String>,
    pub roadmap: Vec<RoadmapItem>,
    pub images: Vec<ResolvedImage>,
    pub familiarity: Familiarity,
    pub university_level: Option<u16>,
}

pub fn generation_context(
    workspace: &Workspace,
    course_id: CourseId,
) -> StudyResult<GenerationContext> {
    let course = workspace.course(course_id)?;
    let study = read(&workspace.connection()?, course_id, course.title)?;
    let images = attachments::resolve_all(workspace, &study.images)?;
    Ok(GenerationContext {
        topic: study.topic,
        syllabus: study.syllabus,
        existing_titles: study
            .concepts
            .into_iter()
            .map(|concept| concept.title)
            .collect(),
        roadmap: study.roadmap,
        images,
        familiarity: study.familiarity,
        university_level: study.university_level,
    })
}

pub fn install_roadmap(
    workspace: &Workspace,
    course_id: CourseId,
    context: (&str, &str),
    roadmap: Vec<RoadmapItem>,
) -> StudyResult<Value> {
    with_study(workspace, course_id, |study, _| {
        let (topic, syllabus) = context;
        if study.topic != topic || study.syllabus != syllabus {
            return Err(
                "Your course changed while the tutor was planning the roadmap. Try again.".into(),
            );
        }
        study.roadmap = roadmap;
        Ok(true)
    })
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
    attached_images: Vec<String>,
    criteria: Vec<String>,
    points: u16,
    #[serde(skip_serializing)]
    pub images: Vec<ResolvedImage>,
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
    let images = attachments::resolve_all(workspace, &answer.images)?;
    let attached_images = images.iter().map(|img| img.name.clone()).collect();
    Ok(WrittenSubmission {
        question_id: item.question_id.clone(),
        question: question.prompt.clone(),
        answer: answer.text.clone(),
        attached_images,
        criteria: criteria.clone(),
        points: question.points,
        images,
    })
}

/// True when one criterion (repeated in the rubric) was judged both met and not met.
fn contradictory_reviews(criteria: &[String], reviews: &[CriterionReview]) -> bool {
    let mut verdicts: HashMap<String, bool> = HashMap::new();
    criteria.iter().zip(reviews).any(|(criterion, review)| {
        *verdicts.entry(normalized(criterion)).or_insert(review.met) != review.met
    })
}

pub fn apply_written_review(
    workspace: &Workspace,
    course: CourseId,
    id: AttemptId,
    submitted: WrittenSubmission,
    reviews: Vec<CriterionReview>,
) -> StudyResult<Value> {
    let has_images = !submitted.images.is_empty();
    if reviews.len() != submitted.criteria.len()
        || reviews.iter().any(|review| {
            !bounded(&review.feedback, 1000)
                || (review.met
                    && (!bounded(&review.evidence, 800)
                        || (!has_images && !submitted.answer.contains(review.evidence.trim()))))
        })
    {
        return Err(
            "The reviewer did not provide valid evidence for every rubric criterion.".into(),
        );
    }
    if contradictory_reviews(&submitted.criteria, &reviews) {
        return Err("The reviewer judged the same rubric criterion two different ways.".into());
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

pub fn install_note(
    workspace: &Workspace,
    course_id: CourseId,
    context: &GenerationContext,
    artifacts: &[Value],
    expected_title: &str,
) -> StudyResult<Value> {
    let draft = artifacts.iter().rev()
        .find(|item| item["kind"] == "create_note")
        .map(|item| &item["draft"])
        .ok_or("The tutor did not write a study guide.")?;
    if draft["title"].as_str() != Some(expected_title) {
        return Err("The tutor returned a guide for a different topic.".into());
    }
    let concept: Concept = serde_json::from_value(json!({
        "id": ConceptId::new(), "title": expected_title, "summary": draft["summary"],
        "body": draft["body"], "example": draft["example"],
        "formulas": draft.get("formulas").filter(|v| !v.is_null()).cloned().unwrap_or(json!([])),
        "diagrams": draft.get("diagrams").filter(|v| !v.is_null()).cloned().unwrap_or(json!([])),
        "source": if context.syllabus.trim().is_empty() {
            "Tutor-generated lesson"
        } else {
            "Tutor-generated from your course syllabus"
        },
    })).map_err(|_| "The tutor returned an incomplete study guide.")?;
    with_study(workspace, course_id, |study, _| {
        if study.topic != context.topic || study.syllabus != context.syllabus
            || study.roadmap != context.roadmap
        {
            return Err("The course changed while the guide was being written. Try again.".into());
        }
        if study.concepts.iter().any(|item| normalized(&item.title) == normalized(expected_title)) {
            return Err("This topic already has a study guide.".into());
        }
        study.concepts.push(concept);
        Ok(true)
    })
}

fn assessment_exists(study: &Study, concept_id: ConceptId, assessment: Assessment) -> bool {
    study.activities.iter().any(|activity| {
        activity.concept_id == concept_id && activity.kind == assessment.kind()
            && activity.mock_concepts.is_empty()
    })
}

pub fn assessment_reference(
    workspace: &Workspace,
    course_id: CourseId,
    concept_id: ConceptId,
    assessment: Assessment,
) -> StudyResult<Value> {
    let course = workspace.course(course_id)?;
    let study = read(&workspace.connection()?, course_id, course.title)?;
    let concept = study.concepts.iter().find(|item| item.id == concept_id)
        .ok_or("Open a saved study guide before generating an assessment.")?;
    if assessment_exists(&study, concept_id, assessment) {
        return Err("This assessment has already been generated.".into());
    }
    let subtopics = study.roadmap.iter()
        .find(|item| normalized(&item.title) == normalized(&concept.title))
        .map(|item| &item.subtopics);
    Ok(json!({
        "title": concept.title,
        "subtopics": subtopics,
        "summary": concept.summary,
        "body": concept.body,
    }))
}

/// A study topic's saved notes as flashcard source material: its title and the notes text cards must quote.
pub fn flashcard_source(
    workspace: &Workspace,
    course_id: CourseId,
    concept_id: ConceptId,
) -> StudyResult<(String, String)> {
    let course = workspace.course(course_id)?;
    let study = read(&workspace.connection()?, course_id, course.title)?;
    let concept = study.concepts.iter().find(|item| item.id == concept_id)
        .ok_or("Save a study guide for this topic before making flashcards.")?;
    let text = [&concept.summary, &concept.body, &concept.example]
        .iter().filter(|part| !part.trim().is_empty()).map(|part| part.as_str()).collect::<Vec<_>>().join("\n\n");
    Ok((concept.title.clone(), text))
}

/// What one study topic already has, for a study pack: its title, its saved guide (if any), and whether that
/// guide already has a practice quiz and flashcards. The topic is a saved guide or a roadmap topic by title.
pub struct PackTopic {
    pub title: String,
    pub concept_id: Option<ConceptId>,
    pub quiz: bool,
    pub flashcards: bool,
}

pub fn pack_topic(
    workspace: &Workspace,
    course_id: CourseId,
    concept_id: Option<ConceptId>,
    subtopic: Option<&str>,
) -> StudyResult<PackTopic> {
    let course = workspace.course(course_id)?;
    let connection = workspace.connection()?;
    let study = read(&connection, course_id, course.title)?;
    let concept = match concept_id {
        Some(id) => Some(study.concepts.iter().find(|item| item.id == id).ok_or("This study topic was removed.")?),
        None => {
            let title = subtopic.ok_or("Choose a study topic for the study pack.")?;
            study.concepts.iter().find(|item| normalized(&item.title) == normalized(title))
        }
    };
    let title = match concept {
        Some(concept) => concept.title.clone(),
        None => study.roadmap.iter().find(|item| Some(normalized(&item.title)) == subtopic.map(normalized))
            .map(|item| item.title.clone()).ok_or("Choose a topic from the course roadmap.")?,
    };
    let Some(concept) = concept else {
        return Ok(PackTopic { title, concept_id: None, quiz: false, flashcards: false });
    };
    let decks = flashcards::decks(&connection, &course_id.to_string(), OffsetDateTime::now_utc())?;
    let flashcards = decks.iter().any(|deck| deck["concept_id"] == concept.id.to_string());
    Ok(PackTopic {
        title,
        concept_id: Some(concept.id),
        quiz: assessment_exists(&study, concept.id, Assessment::Quiz),
        flashcards,
    })
}

/// Saves the tutor's flashcards for one study topic, keeping only cards that quote its saved notes.
pub fn install_flashcards(
    workspace: &Workspace,
    course_id: CourseId,
    concept_id: ConceptId,
    artifacts: &[Value],
) -> StudyResult<usize> {
    let (title, notes) = flashcard_source(workspace, course_id, concept_id)?;
    let cards = flashcards::quoted_cards(artifacts, &title, &notes)?;
    let mut connection = workspace.connection()?;
    flashcards::add_cards(&mut connection, &course_id.to_string(), &concept_id.to_string(), &cards, OffsetDateTime::now_utc())
}

/// The course's flashcard decks, one per study topic that has cards, titled from the saved guides.
pub fn flashcard_decks(workspace: &Workspace, course_id: CourseId) -> StudyResult<Value> {
    let course = workspace.course(course_id)?;
    let connection = workspace.connection()?;
    let study = read(&connection, course_id, course.title.clone())?;
    let mut decks = flashcards::decks(&connection, &course_id.to_string(), OffsetDateTime::now_utc())?;
    for deck in &mut decks {
        let title = study.concepts.iter().find(|item| deck["concept_id"] == item.id.to_string())
            .map(|item| item.title.clone());
        deck["title"] = json!(title.unwrap_or_else(|| "Removed topic".into()));
    }
    let topics: Vec<Value> = study.concepts.iter()
        .map(|item| json!({"concept_id": item.id.to_string(), "title": item.title})).collect();
    Ok(json!({"course_id": course_id.to_string(), "title": course.title, "decks": decks, "topics": topics}))
}

/// The next due card in one study topic's deck, or when its next card is due.
pub fn next_flashcard(workspace: &Workspace, course_id: CourseId, concept_id: ConceptId) -> StudyResult<Value> {
    let mut next = flashcards::next_due(
        &workspace.connection()?, &course_id.to_string(), &concept_id.to_string(), OffsetDateTime::now_utc(),
    )?;
    let decks = flashcard_decks(workspace, course_id)?;
    next["deck"] = decks["decks"].as_array().into_iter().flatten()
        .find(|deck| deck["concept_id"] == concept_id.to_string()).cloned().unwrap_or(Value::Null);
    Ok(next)
}

/// Records one recall rating for a card in this course and returns the card's next due time.
pub fn rate_flashcard(
    workspace: &Workspace,
    course_id: CourseId,
    card_id: i64,
    rating: flashcards::Rating,
) -> StudyResult<Value> {
    workspace.course(course_id)?;
    let mut connection = workspace.connection()?;
    flashcards::record(&mut connection, &course_id.to_string(), card_id, rating, OffsetDateTime::now_utc())
}

impl GeneratedPlan {
    /// Every selected topic needs a question that cites a passage about it.
    pub fn require_topic_evidence(&self, topics: &[String], evidence: &[(String, crate::rede::Passage)]) -> StudyResult<()> {
        for topic in topics {
            let covered = self.concepts.iter().flat_map(|concept| &concept.questions).any(|question| {
                evidence.iter().any(|(label, passage)| question.evidence.contains(label) && crate::rede_sources::matches_topic(passage, topic))
            });
            if !covered {
                return Err(format!("The generated assessment has no cited question for topic: {topic}. Generate it again."));
            }
        }
        Ok(())
    }

    pub fn from_assessment(
        artifacts: &[Value], assessment: Assessment, title: &str, question_count: usize,
        evidence: &[(String, crate::rede::Passage)],
    ) -> StudyResult<Self> {
        let draft = artifacts.iter().rev()
            .find(|item| item["kind"] == assessment.tool() && item["draft"]["title"] == title)
            .map(|item| &item["draft"])
            .ok_or("The tutor did not return the approved assessment.")?;
        let questions: Vec<GeneratedQuestion> = serde_json::from_value(draft["questions"].clone())
            .map_err(|_| "The tutor returned incomplete questions.")?;
        let evidence_map: BTreeMap<String, AssessmentEvidence> = evidence.iter().map(|(label, passage)| (label.clone(), AssessmentEvidence {
            source_id: passage.source_id.clone(), revision: passage.revision, position: passage.position,
            title: passage.title.clone(), section: passage.section.clone(),
        })).collect();
        let allowed: HashSet<String> = evidence_map.keys().cloned().collect();
        let mut seen = HashSet::new();
        if questions.len() != question_count || !questions.iter().all(|q| {
            question_ok(q) && evidence_labels_ok(&q.evidence, &allowed) && seen.insert(normalized(&q.prompt))
        }) {
            return Err("The tutor returned invalid or duplicate questions.".into());
        }
        let exam_minutes = if matches!(assessment, Assessment::Mock) {
            draft["minutes"].as_u64().and_then(|n| u16::try_from(n).ok())
                .filter(|n| (MOCK_MIN_MINUTES..=180).contains(n))
                .ok_or("The tutor returned an invalid mock duration.")?
        } else {
            0
        };
        Ok(Self { concepts: vec![GeneratedConcept {
            title: title.to_owned(),
            #[cfg(test)]
            summary: String::new(),
            #[cfg(test)]
            body: String::new(),
            #[cfg(test)]
            formulas: Vec::new(),
            #[cfg(test)]
            example: String::new(),
            #[cfg(test)]
            diagrams: Vec::new(),
            questions,
            #[cfg(test)]
            assignments: Vec::new(),
            exam_minutes,
        }], evidence_map })
    }
}

pub fn install_assessment(
    workspace: &Workspace,
    course_id: CourseId,
    concept_id: ConceptId,
    assessment: Assessment,
    mut plan: GeneratedPlan,
) -> StudyResult<Value> {
    let item = plan.concepts.pop().ok_or("No verified assessment to save.")?;
    // Synchronize guides before checking the source rows in the saving transaction.
    crate::rede_sources::rede_sources_impl(workspace, course_id)?;
    let cited: Vec<_> = item.questions.iter().flat_map(|q| &q.evidence)
        .filter_map(|label| plan.evidence_map.get(label)).cloned().collect();
    with_study_checked(workspace, course_id, |tx| {
        if running_mock_strict(tx)? { return Err("A mock exam is running. Try again after it ends.".into()); }
        let current_guides = indexed_guides_from_connection(tx, course_id, String::new())?;
        for evidence in &cited {
            let current: bool = tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM rede_sources s JOIN rede_source_passages p ON p.source_id=s.id AND p.revision=s.revision WHERE s.course_id=?1 AND s.id=?2 AND s.enabled=1 AND s.removed=0 AND s.revision=?3 AND p.position=?4)",
                params![course_id.to_string(), evidence.source_id, evidence.revision, evidence.position as i64], |r| r.get(0),
            ).map_err(storage)?;
            if !current { return Err("The assessment evidence changed or was disabled. Generate the assessment again.".into()); }
            if evidence.source_id.starts_with("guide:") {
                let content: String = tx.query_row("SELECT content FROM rede_sources WHERE id=?1", [&evidence.source_id], |r| r.get(0)).map_err(storage)?;
                if !current_guides.iter().any(|guide| guide.id == evidence.source_id && guide.text == content) {
                    return Err("The assessment evidence changed or was disabled. Generate the assessment again.".into());
                }
            }
        }
        Ok(())
    }, |study, _| {
        if !study.concepts.iter().any(|concept| concept.id == concept_id && concept.title == item.title) {
            return Err("The study guide changed while the assessment was being prepared.".into());
        }
        if assessment_exists(study, concept_id, assessment) {
            return Ok(false);
        }
        let existing: HashSet<_> = study.activities.iter()
            .flat_map(|activity| &activity.questions)
            .map(|question| normalized(&question.prompt)).collect();
        if item.questions.iter().any(|question| existing.contains(&normalized(&question.prompt))) {
            return Err("The generated assessment repeats an existing question.".into());
        }
        let (label, instructions, duration_minutes) = match assessment {
            Assessment::Quiz => ("Practice quiz", "Answer each question, then review the feedback after submitting.".into(), None),
            Assessment::Mock => ("Timed mock", format!("Complete the mock in {} minutes. Feedback appears after submission or the deadline.", item.exam_minutes), Some(item.exam_minutes)),
        };
        let questions = item.questions.into_iter().enumerate().map(|(index, question)| {
            let correct = question.choices[question.correct_index].clone();
            Question {
                id: format!("q{}", index + 1), prompt: question.prompt, choices: question.choices,
                points: 1, key: Key::Exact(correct), feedback: question.feedback, diagram: question.diagram,
                check: question.check,
                evidence: question.evidence.iter().filter_map(|label| plan.evidence_map.get(label).cloned()).collect(),
            }
        }).collect();
        study.activities.push(Activity {
            id: format!("{concept_id}-{}", assessment.tool()), concept_id, kind: assessment.kind(),
            title: format!("{label} · {}", item.title), instructions, format: "multiple_choice".into(),
            allowed_help: matches!(assessment, Assessment::Quiz), duration_minutes, questions,
            mock_concepts: BTreeMap::new(),
        });
        study.refresh_course_mock();
        Ok(true)
    })
}

#[cfg(test)]
pub fn install_plan(
    workspace: &Workspace,
    course_id: CourseId,
    context: (&str, &str, &[String]),
    plan: GeneratedPlan,
) -> StudyResult<Value> {
    with_study(workspace, course_id, |study, _| {
        let (topic, syllabus, existing_titles) = context;
        if study.topic != topic
            || study.syllabus != syllabus
            || study
                .concepts
                .iter()
                .map(|concept| &concept.title)
                .ne(existing_titles)
        {
            return Err(
                "Your course changed while the tutor was preparing the plan. Try again.".into(),
            );
        }
        let mut titles: HashSet<_> = existing_titles
            .iter()
            .map(|title| normalized(title))
            .collect();
        let mut prompts: HashSet<_> = study
            .activities
            .iter()
            .flat_map(|activity| &activity.questions)
            .chain(study.concepts.iter().flat_map(|concept| {
                concept
                    .course_exam_question
                    .iter()
                    .chain(&concept.course_exam_questions)
            }))
            .map(|question| normalized(&question.prompt))
            .collect();
        for item in &plan.concepts {
            if !titles.insert(normalized(&item.title)) {
                return Err(format!(
                    "The course already contains the concept “{}”. Try generating again.",
                    item.title.trim()
                ));
            }
            if item
                .questions
                .iter()
                .any(|question| !prompts.insert(normalized(&question.prompt)))
            {
                return Err("Generated assessment questions must differ from the existing questions. Try generating again.".into());
            }
        }
        for item in plan.concepts {
            let mut questions = item.questions.into_iter();
            let mut next_questions = |size: usize| -> Vec<Question> {
                questions
                    .by_ref()
                    .take(size)
                    .enumerate()
                    .map(|(index, question)| {
                        let correct = question.choices[question.correct_index].clone();
                        Question {
                            id: format!("q{}", index + 1),
                            prompt: question.prompt,
                            choices: question.choices,
                            points: 1,
                            key: Key::Exact(correct),
                            feedback: question.feedback,
                            diagram: question.diagram,
                            evidence: Vec::new(),
                            check: question.check,
                        }
                    })
                    .collect()
            };
            // diagnostic, guided practice, transfer quiz and recall review, then the concept mock
            let sizes = [ASSESSMENT_SIZE, ASSESSMENT_SIZE, ASSESSMENT_SIZE, ASSESSMENT_SIZE, CONCEPT_MOCK_SIZE];
            let assessments = sizes.map(&mut next_questions);
            let course_exam_questions = next_questions(COURSE_MOCK_SHARE);
            let concept = Concept {
                id: ConceptId::new(),
                title: item.title,
                summary: item.summary,
                body: item.body,
                formulas: item.formulas,
                example: item.example,
                source: if syllabus.trim().is_empty() {
                    "Tutor-generated lesson".into()
                } else {
                    "Tutor-generated from your course syllabus".into()
                },
                studied: false,
                course_exam_question: None,
                course_exam_questions,
                diagrams: item.diagrams,
            };
            let assignments = item
                .assignments
                .into_iter()
                .map(|assignment| Question {
                    id: "q1".into(),
                    prompt: assignment.instructions,
                    choices: Vec::new(),
                    points: assignment.rubric.len() as u16,
                    key: Key::Rubric(assignment.rubric),
                    feedback: "Add your answer before handing in the assignment.".into(),
                    diagram: None,
                    evidence: Vec::new(),
                    check: None,
                })
                .collect();
            pilot::add_sets(
                &mut study.activities,
                &concept,
                &format!("concept-{}", concept.id),
                assessments,
                assignments,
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
        study.refresh_course_mock();
        Ok(true)
    })
}

fn with_study(
    workspace: &Workspace,
    course_id: CourseId,
    change: impl FnOnce(&mut Study, OffsetDateTime) -> StudyResult<bool>,
) -> StudyResult<Value> {
    with_study_checked(workspace, course_id, |_| Ok(()), change)
}

fn with_study_checked(
    workspace: &Workspace,
    course_id: CourseId,
    check: impl FnOnce(&Connection) -> StudyResult<()>,
    change: impl FnOnce(&mut Study, OffsetDateTime) -> StudyResult<bool>,
) -> StudyResult<Value> {
    let course = workspace.course(course_id)?;
    let mut connection = workspace.connection()?;
    let tx = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(storage)?;
    check(&tx)?;
    let mut study = read(&tx, course_id, course.title.clone())?;
    let now = OffsetDateTime::now_utc();
    let upgraded = study.refresh_course_mock();
    let expired = study.expire(now);
    let updated = change(&mut study, now)?;
    if upgraded || expired || updated {
        let document = serde_json::to_string(&study).map_err(storage)?;
        tx.execute(
            "INSERT INTO desktop_study (course_id, document) VALUES (?1, ?2)
             ON CONFLICT (course_id) DO UPDATE SET document = excluded.document",
            params![course_id.to_string(), document],
        )
        .map_err(storage)?;
    }
    tx.commit().map_err(storage)?;
    if updated && !study.concepts.is_empty()
        && let Ok(notes_dir) = workspace.notes_dir()
        && let Ok(pdf) = notes_pdf::render_notes_pdf(&course.title, &sections_for(&study, None))
    {
        let _ = std::fs::write(notes_dir.join(format!("{course_id}.pdf")), pdf);
    }
    let mut view = study.view(course_id, course.title, now);
    view["images"] = json!(attachments::view_items(workspace, &study.images));
    if let Some(attempts_json) = view["attempts"].as_array_mut() {
        for (idx, attempt_obj) in attempts_json.iter_mut().enumerate() {
            if let Some(stored_attempt) = study.attempts.get(idx)
                && let Some(answers_json) = attempt_obj["answers"].as_array_mut()
            {
                for (a_idx, ans_obj) in answers_json.iter_mut().enumerate() {
                    if let Some(stored_ans) = stored_attempt.answers.get(a_idx) {
                        ans_obj["images"] =
                            json!(attachments::view_items(workspace, &stored_ans.images));
                    }
                }
            }
        }
    }
    Ok(view)
}

fn sections_for(study: &Study, concept_id: Option<ConceptId>) -> Vec<NoteSection> {
    study
        .concepts
        .iter()
        .filter(|c| concept_id.is_none_or(|id| c.id == id))
        .map(|c| NoteSection {
            title: c.title.clone(),
            summary: c.summary.clone(),
            body: c.body.clone(),
            formulas: c.formulas.clone(),
            example: c.example.clone(),
            diagrams: c.diagrams.clone(),
            practice: PRACTICE_DIRECTION,
        })
        .collect()
}

pub fn open_notes_pdf(
    workspace: &Workspace,
    course_id: CourseId,
    concept_id: Option<ConceptId>,
) -> StudyResult<Value> {
    let course = workspace.course(course_id)?;
    let connection = workspace.connection()?;
    let study = read(&connection, course_id, course.title.clone())?;
    let sections = sections_for(&study, concept_id);
    let doc_title = if let Some(single) = sections.first().filter(|_| concept_id.is_some()) {
        format!("{} · {}", course.title, single.title)
    } else {
        course.title.clone()
    };
    let pdf = notes_pdf::render_study_pdf(&doc_title, &sections, concept_id.is_some())?;
    let notes_dir = workspace.notes_dir()?;
    let filename = match concept_id {
        Some(id) => format!(
            "{} - {}.pdf",
            notes_pdf::safe_filename_stem(&doc_title),
            id
        ),
        None => format!("{} - Study Notes.pdf", notes_pdf::safe_filename_stem(&course.title)),
    };
    let path = notes_dir.join(filename);
    std::fs::write(&path, &pdf).map_err(storage)?;
    notes_pdf::open_in_viewer(&path)?;
    Ok(json!({ "path": path }))
}

pub fn save_notes_pdf(
    workspace: &Workspace,
    course_id: CourseId,
    concept_id: Option<ConceptId>,
) -> StudyResult<Value> {
    let course = workspace.course(course_id)?;
    let connection = workspace.connection()?;
    let study = read(&connection, course_id, course.title.clone())?;
    let sections = sections_for(&study, concept_id);
    let doc_title = if let Some(single) = sections.first().filter(|_| concept_id.is_some()) {
        format!("{} - {}", course.title, single.title)
    } else {
        course.title.clone()
    };
    let pdf = notes_pdf::render_study_pdf(&doc_title, &sections, concept_id.is_some())?;
    let saved = notes_pdf::save_to_downloads(&doc_title, &pdf)?;
    Ok(json!({ "path": saved }))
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
    let mut study: Study = content
        .map(|payload| serde_json::from_str(&payload).map_err(storage))
        .unwrap_or_else(|| Ok(Study::new(title)))?;
    study.roadmap = compact_legacy_roadmap(study.roadmap);
    Ok(study)
}

fn compact_legacy_roadmap(roadmap: Vec<RoadmapItem>) -> Vec<RoadmapItem> {
    if roadmap.len() <= ROADMAP_MAX_ITEMS {
        return roadmap;
    }
    let size = roadmap.len().div_ceil(ROADMAP_MAX_ITEMS);
    roadmap.chunks(size).collect::<Vec<_>>().into_iter().enumerate().map(|(index, group)| {
        let first = &group[0];
        if group.len() == 1 {
            return first.clone();
        }
        let last = &group[group.len() - 1];
        let start: String = first.title.chars().take(55).collect();
        let end: String = last.title.chars().take(55).collect();
        RoadmapItem {
            title: format!("{} · {start} to {end}", index + 1),
            summary: format!("Covers {} related topics from your original roadmap.", group.len()),
            subtopics: group.iter().map(|item| format!("{}: {}", item.title, item.subtopics.join(", "))).collect(),
        }
    }).collect()
}

fn storage(_: impl std::fmt::Display) -> String {
    "Tutorio could not read or update the study workspace.".into()
}

#[cfg(test)]
mod tests {
    #[test]
    fn assessment_evidence_labels_are_required_known_and_distinct() {
        use super::evidence_labels_ok;
        let allowed = ["E1".to_owned(), "E2".to_owned()].into_iter().collect();
        assert!(evidence_labels_ok(&["E1".into()], &allowed));
        assert!(!evidence_labels_ok(&[], &allowed));
        assert!(!evidence_labels_ok(&["E3".into()], &allowed));
        assert!(!evidence_labels_ok(&["E1".into(), "E1".into()], &allowed));
        assert!(!evidence_labels_ok(&["E1".into(), "E2".into(), "E1".into(), "E2".into()], &allowed));
    }

    #[test]
    fn older_saved_questions_load_without_evidence() {
        use super::{Key, Question};
        let question = Question { id: "q1".into(), prompt: "Q?".into(), choices: vec!["A".into(), "B".into()],
            points: 1, key: Key::Exact("A".into()), feedback: "F".into(), diagram: None, evidence: Vec::new(), check: None };
        let mut saved = serde_json::to_value(question).unwrap();
        saved.as_object_mut().unwrap().remove("evidence");
        let loaded: Question = serde_json::from_value(saved).unwrap();
        assert!(loaded.evidence.is_empty());
    }

    #[test]
    fn contradictory_verdicts_for_one_criterion_are_distrusted() {
        use super::{contradictory_reviews, CriterionReview};
        let review = |met| CriterionReview { met, evidence: String::new(), feedback: "f".into() };
        let criteria: Vec<String> = ["Shows units", "Names the law", "shows  UNITS"].map(String::from).into();
        assert!(contradictory_reviews(&criteria, &[review(true), review(false), review(false)]));
        assert!(!contradictory_reviews(&criteria, &[review(true), review(false), review(true)]));
        let distinct: Vec<String> = ["Shows units", "Names the law"].map(String::from).into();
        assert!(!contradictory_reviews(&distinct, &[review(true), review(false)]));
    }

    #[test]
    fn typed_answers_ignore_zero_width_fullwidth_and_unicode_minus() {
        use super::{typed_answer_matches, Key};
        let number = Key::Number(-3.5);
        assert!(typed_answer_matches(&number, "-3.5"));
        assert!(typed_answer_matches(&number, "\u{2212}3.5"));
        assert!(typed_answer_matches(&number, "\u{2212}\u{ff13}.5\u{200b}"));
        assert!(typed_answer_matches(&number, "\u{feff}-3.5\u{2060}"));
        assert!(!typed_answer_matches(&number, "3.5"));
        let exact = Key::Exact("Mitochondria".into());
        assert!(typed_answer_matches(&exact, "mito\u{200d}chondria"));
        assert!(typed_answer_matches(&exact, "\u{ff2d}itochondria"));
        assert!(!typed_answer_matches(&exact, "mitochondrion"));
        assert!(!typed_answer_matches(&exact, "\u{200b}"));
        assert!(!typed_answer_matches(&Key::Rubric(vec![]), "anything"));
    }

    #[test]
    fn note_words_count_math_spans_once_and_skip_markup() {
        use super::note_words;
        assert_eq!(note_words("## The law\n\nForce $F = ma$ holds."), 5);
        assert_eq!(note_words("$$a' = a - \\frac{dV}{dt}$$\n\n[[diagram 2]]\n\n| A | B |\n|---|---|\n> Note"), 4);
        assert_eq!(note_words("Costs $5 today"), 3);
    }

    #[test]
    fn go_deeper_splits_off_the_last_section() {
        use super::split_go_deeper;
        assert_eq!(split_go_deeper("## Core\n\nIdea.\n\n## Go deeper\n\nMore."), ("## Core\n\nIdea.\n\n", "\nMore."));
        assert_eq!(split_go_deeper("## Core\n\nIdea."), ("## Core\n\nIdea.", ""));
    }

    use super::*;

    #[test]
    fn grades_follow_the_unilag_scale_at_every_boundary() {
        let grades: Vec<_> = [39, 40, 44, 45, 49, 50, 59, 60, 69, 70, 100].into_iter().map(grade_for_percent).collect();
        assert_eq!(grades, ["F", "E", "E", "D", "D", "C", "C", "B", "B", "A", "A"]);
        assert_eq!(grade_for_percent(0), "F");
    }

    #[test]
    fn a_study_stored_before_goal_setup_loads_without_it() {
        let old = r#"{"topic":"Statistics","syllabus":"","exam_date":"2027-01-14","target_percent":70,
            "familiarity":"beginner","concepts":[],"activities":[],"attempts":[]}"#;
        let study: Study = serde_json::from_str(old).unwrap();
        assert_eq!((study.preparedness, study.hours_per_week), (None, None));
        assert_eq!(study.exam_date.as_deref(), Some("2027-01-14"));
    }

    #[test]
    fn set_goal_validates_then_sets_the_goal_and_keeps_an_omitted_exam_date() {
        let mut study = Study::new("Statistics".into());
        study.exam_date = Some("2027-01-14".into());
        let goal = |exam_date: Option<&str>, target, preparedness, hours| Action::SetGoal {
            exam_date: exam_date.map(Into::into), target_percent: target, preparedness, hours_per_week: hours,
        };
        for (bad, message) in [
            (goal(None, 0, 3, 10), "target"),
            (goal(None, 101, 3, 10), "target"),
            (goal(None, 70, 0, 10), "Preparedness"),
            (goal(None, 70, 6, 10), "Preparedness"),
            (goal(None, 70, 3, 0), "hours"),
            (goal(None, 70, 3, 81), "hours"),
            (goal(Some("14/01/2027"), 70, 3, 10), "exam date"),
        ] {
            let error = study.apply(bad, OffsetDateTime::UNIX_EPOCH).err().unwrap();
            assert!(error.contains(message), "{error}");
        }
        assert_eq!((study.target_percent, study.preparedness), (70, None));
        study.apply(goal(None, 65, 2, 12), OffsetDateTime::UNIX_EPOCH).unwrap();
        assert_eq!(study.exam_date.as_deref(), Some("2027-01-14"));
        assert_eq!((study.target_percent, study.preparedness, study.hours_per_week), (65, Some(2), Some(12)));
        // Familiarity (teaching depth) is a separate setting and stays as it was.
        assert!(matches!(study.familiarity, Familiarity::Beginner));
        study.apply(goal(Some("2027-02-01"), 65, 2, 12), OffsetDateTime::UNIX_EPOCH).unwrap();
        assert_eq!(study.exam_date.as_deref(), Some("2027-02-01"));
    }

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
                    images: Vec::new(),
                }],
                assisted,
                true,
                now,
            )
            .unwrap();
    }

    #[test]
    fn course_view_scores_exam_readiness_over_studied_topics() {
        let mut study = pilot();
        let now = OffsetDateTime::UNIX_EPOCH;
        let course = CourseId::new();
        let first = study.concepts[0].clone();
        let total = study.concepts.len() + 1;
        assert_eq!(
            study.view(course, "STA101".into(), now)["readiness"]["exam"]["status"],
            "no_exam"
        );
        study.exam_date = Some("1970-01-11".into());
        study.roadmap.push(RoadmapItem {
            title: "A topic with no guide yet".into(),
            summary: String::new(),
            subtopics: Vec::new(),
        });
        let view = study.view(course, "STA101".into(), now);
        let exam = &view["readiness"]["exam"];
        assert_eq!(exam["status"], "ready");
        assert_eq!(exam["percent"], 0);
        assert_eq!(exam["daysLeft"], 10);
        assert_eq!(exam["line"], "You're 0% ready for STA101");
        assert_eq!(exam["boost"]["conceptId"], json!(first.id));
        assert_eq!(exam["boost"]["name"], json!(first.title));
        assert_eq!(exam["coverage"], json!({"studied": 0, "total": total}));
        study
            .apply(Action::RecordStudy { concept_id: first.id }, now)
            .unwrap();
        let view = study.view(course, "STA101".into(), now);
        assert_eq!(
            view["readiness"]["exam"]["coverage"],
            json!({"studied": 1, "total": total})
        );
        study.exam_date = Some("1969-12-31".into());
        assert_eq!(
            study.view(course, "STA101".into(), now)["readiness"]["exam"]["status"],
            "exam_passed"
        );
    }

    #[test]
    fn diagnostic_answers_cannot_lift_mastery_past_developing() {
        let mut study = pilot();
        let now = OffsetDateTime::UNIX_EPOCH;
        let course = CourseId::new();
        let id = study.concepts[0].id;
        study.apply(Action::RecordStudy { concept_id: id }, now).unwrap();
        answer(&mut study, "interval-quiz", "The interval estimates the average, not individual wait times", false, now);
        answer(&mut study, "interval-diagnostic", "How often the procedure captures the parameter", false, now + Duration::seconds(1));
        let view = study.view(course, "Statistics".into(), now + Duration::seconds(2));
        assert_eq!(view["readiness"]["covered"], 0, "a diagnostic must not make the concept proficient");
        answer(&mut study, "interval-practice", "Collecting a larger comparable sample", false, now + Duration::seconds(3));
        let view = study.view(course, "Statistics".into(), now + Duration::seconds(4));
        assert_eq!(view["readiness"]["covered"], 1);
    }

    #[test]
    fn the_chat_plan_and_the_readiness_pane_show_the_same_percent() {
        let dir = tempfile::tempdir().unwrap();
        let workspace = Workspace::open(&dir.path().join("tutorio.db")).unwrap();
        init(&workspace.connection().unwrap()).unwrap();
        let course = workspace.create_course("STA111").unwrap().id;
        load_pilot_with_longer_diagnostic(&workspace, course, 0).unwrap();
        with_study(&workspace, course, |study, now| {
            study.exam_date = Some((now.date() + Duration::days(20)).to_string());
            answer(study, "interval-quiz", "The interval estimates the average, not individual wait times", false, now);
            Ok(true)
        })
        .unwrap();
        let view = change(&workspace, course, None).unwrap();
        let exam = view["readiness"]["exam"]["percent"].as_u64().unwrap();
        assert_ne!(exam, view["readiness"]["percent"].as_u64().unwrap(), "the two scores must differ for this to test anything");
        assert_eq!(u64::from(plan_source(&workspace, course).unwrap().readiness_percent), exam);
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
    fn course_mock_preserves_evidence_and_hides_submitted_feedback_until_it_ends() {
        let mut study = pilot();
        let now = OffsetDateTime::UNIX_EPOCH;
        let course = CourseId::new();
        let evidence = AssessmentEvidence { source_id: "source".into(), revision: 1, position: 0, title: "Lecture".into(), section: "Section".into() };
        study.concepts[0].course_exam_question.as_mut().unwrap().evidence.push(evidence.clone());
        study.activities.retain(|activity| activity.mock_concepts.is_empty());
        assert!(study.refresh_course_mock());
        let mock_id = study.course_mock_id().unwrap();
        let mock = study.activities.iter().find(|activity| activity.id == mock_id).unwrap();
        assert_eq!(mock.questions[0].evidence[0].source_id, "source");
        let practice = study.activities.iter_mut().find(|activity| activity.id == "interval-practice").unwrap();
        practice.questions[0].evidence.push(evidence);
        answer(&mut study, "interval-practice", "Collecting a larger comparable sample", false, now);
        let view = study.view(course, "Statistics".into(), now);
        let shown = |view: &Value, id: &str| view["activities"].as_array().unwrap().iter().find(|activity| activity["id"] == id).unwrap()["questions"][0].clone();
        assert_eq!(shown(&view, "interval-practice")["evidence"][0]["sourceId"], "source");
        study.start(mock_id.clone(), now).unwrap();
        let view = study.view(course, "Statistics".into(), now);
        assert!(shown(&view, "interval-practice").get("evidence").is_none());
        assert!(shown(&view, &mock_id).get("evidence").is_none());
        assert_eq!(view["attempts"][0]["feedback"], json!([]));
        assert_eq!(view["attempts"][0]["answers"], json!([]));
        let attempt = study.attempts.last().unwrap().id;
        study.update(attempt, Vec::new(), false, true, now).unwrap();
        let view = study.view(course, "Statistics".into(), now);
        assert_eq!(shown(&view, &mock_id)["evidence"][0]["sourceId"], "source");
    }

    #[test]
    fn timed_course_mock_grades_each_concept_and_restores_saved_work() {
        let mut study = pilot();
        let now = OffsetDateTime::UNIX_EPOCH;
        let course = CourseId::new();
        answer(
            &mut study,
            "interval-practice",
            "Collecting a larger comparable sample",
            false,
            now,
        );
        answer(&mut study, "centers-practice", "7", false, now);
        let view = study.view(course, "Statistics".into(), now);
        let mock = view["activities"]
            .as_array()
            .unwrap()
            .iter()
            .find(|activity| activity["kind"] == "exam" && activity["questionCount"] == 2)
            .expect("a course with two concepts has a two-question mock");
        assert!(mock["questions"].as_array().unwrap().is_empty());
        let mock_id = mock["id"].as_str().unwrap().to_owned();
        study.start(mock_id.clone(), now).unwrap();
        let view = study.view(course, "Statistics".into(), now);
        let activities = view["activities"].as_array().unwrap();
        let questions = activities
            .iter()
            .find(|activity| activity["id"] == mock_id)
            .unwrap()["questions"]
            .as_array()
            .unwrap();
        assert_ne!(questions[0]["id"], questions[1]["id"]);
        assert!(
            questions
                .iter()
                .all(|question| question.get("key").is_none())
        );
        let attempt_id = study.attempts.last().unwrap().id;
        let draft = vec![Answer {
            question_id: questions[0]["id"].as_str().unwrap().to_owned(),
            text: "It becomes half as large".into(),
            images: Vec::new(),
        }];
        assert!(
            study
                .update(attempt_id, draft.clone(), true, false, now)
                .is_err()
        );
        study.update(attempt_id, draft, false, false, now).unwrap();
        let mut reopened: Study =
            serde_json::from_str(&serde_json::to_string(&study).unwrap()).unwrap();
        assert!(!reopened.expire(now + Duration::minutes(3)));
        assert!(reopened.expire(now + Duration::minutes(4)));
        let view = reopened.view(course, "Statistics".into(), now + Duration::minutes(4));
        let attempt = view["attempts"].as_array().unwrap().last().unwrap();
        assert_eq!(attempt["status"], "timed_out");
        assert_eq!(attempt["score"], 1);
        assert_eq!(attempt["maxScore"], 2);
        assert_eq!(view["concepts"][0]["mastery"], "PROFICIENT");
        assert_eq!(view["concepts"][1]["mastery"], "DEVELOPING");
        assert_eq!(view["concepts"][0]["attemptCount"], 2);
        assert_eq!(view["concepts"][1]["attemptCount"], 2);
        assert_eq!(view["readiness"]["percent"], 50);
    }

    fn authored_plan(title: &str, subject: &str) -> GeneratedPlan {
        let question = |number| {
            json!({
                "prompt": format!("{subject} question {number}?"),
                "choices": ["True", "False"],
                "correct_index": if number == 80 { 1 } else { 0 },
                "feedback": "Revisit the lesson.", "evidence": ["E1"]
            })
        };
        let mut plan = GeneratedPlan::from_artifacts(&[
            json!({"kind": "create_note", "draft": {
                "title": title, "summary": "Core idea.", "body": "## Foundations\n\nStart from a familiar example.", "example": "Worked example."
            }}),
            json!({"kind": "create_quiz", "draft": {
                "title": title, "questions": (1..=40).map(question).collect::<Vec<_>>()
            }}),
            json!({"kind": "set_assignment", "draft": {
                "title": title, "instructions": "Explain your result.", "format": "written",
                "rubric": ["Explain the method."]
            }}),
            json!({"kind": "set_assignment", "draft": {
                "title": title, "instructions": "Explain where the method fails.", "format": "written",
                "rubric": ["Name a failing case.", "Explain why."]
            }}),
            json!({"kind": "set_exam", "draft": {
                "title": title, "minutes": 45, "questions": (41..=80).map(question).collect::<Vec<_>>()
            }}),
        ]).unwrap();
        plan.evidence_map.insert("E1".into(), AssessmentEvidence {
            source_id: "source".into(), revision: 1, position: 0, title: "Guide".into(), section: "Section".into(),
        });
        plan
    }

    #[test]
    fn today_reminders_read_the_workspace_and_hide_dismissed_ones() {
        let dir = tempfile::tempdir().unwrap();
        let workspace = Workspace::open(&dir.path().join("tutorio.db")).unwrap();
        let connection = workspace.connection().unwrap();
        init(&connection).unwrap();
        let course = workspace.create_course("Statistics").unwrap().id;
        install_plan(&workspace, course, ("Statistics", "", &[]), authored_plan("Variance", "Spread")).unwrap();
        let now = OffsetDateTime::now_utc();
        let mut study = read(&connection, course, "Statistics".into()).unwrap();
        study.exam_date = Some((now.date() + Duration::days(3)).to_string());
        study.attempts.push(Attempt {
            id: AttemptId::new(),
            activity_id: study.activities[0].id.clone(),
            status: Status::Submitted,
            started_at: (now - Duration::days(1)).unix_timestamp(),
            deadline: None,
            submitted_at: Some((now - Duration::days(1)).unix_timestamp()),
            answers: Vec::new(),
            assisted: false,
            score: Some(0),
            max_score: 1,
            feedback: Vec::new(),
        });
        connection
            .execute(
                "UPDATE desktop_study SET document = ?2 WHERE course_id = ?1",
                params![course.to_string(), serde_json::to_string(&study).unwrap()],
            )
            .unwrap();

        let found = reminders_at(&workspace, &connection, now, UtcOffset::UTC).unwrap();
        let titles = found.iter().map(|reminder| reminder["title"].as_str().unwrap()).collect::<Vec<_>>();
        assert_eq!(titles, ["Statistics exam in 3 days", "Keep your 1-day streak"]);
        assert_eq!(found[0]["action"], json!({"view": "course", "courseId": course.to_string()}));

        let exam_id = found[0]["id"].as_str().unwrap();
        reminders::dismiss(&connection, exam_id, now).unwrap();
        let left = reminders_at(&workspace, &connection, now, UtcOffset::UTC).unwrap();
        assert_eq!(left.len(), 1);
        assert_eq!(left[0]["title"], "Keep your 1-day streak");
    }

    #[test]
    fn appending_verified_concepts_preserves_running_mocks_and_rejects_duplicates() {
        let dir = tempfile::tempdir().unwrap();
        let workspace = Workspace::open(&dir.path().join("tutorio.db")).unwrap();
        init(&workspace.connection().unwrap()).unwrap();
        let course = workspace.create_course("Algebra").unwrap().id;
        let plan = authored_plan("Linear equations", "Linear");
        assert_eq!(plan.blind_questions().as_array().unwrap().len(), 80);
        let mut checks = [0; 80];
        assert!(!plan.agrees(&checks));
        assert_eq!(plan.disagreements(&(0..80).collect::<Vec<_>>(), &checks), [79]);
        checks[79] = 1;
        assert!(plan.agrees(&checks));
        let first = install_plan(&workspace, course, ("Algebra", "", &[]), plan).unwrap();
        let first_activities = first["activities"].as_array().unwrap();
        assert_eq!(first_activities.len(), 7);
        assert_eq!(first_activities.iter().filter(|activity| activity["kind"] == "assignment").count(), 2);
        assert!(first_activities.iter().all(|activity| {
            let expected = match activity["kind"].as_str() {
                Some("assignment") => 1,
                Some("exam") => 30,
                _ => 10,
            };
            activity["questionCount"] == expected
        }));
        let ctx = generation_context(&workspace, course).unwrap();
        assert_eq!(ctx.existing_titles, ["Linear equations"]);
        let context = (ctx.topic.as_str(), ctx.syllabus.as_str(), ctx.existing_titles.as_slice());
        let duplicate = authored_plan("  LINEAR    equations  ", "Something else");
        assert!(
            install_plan(&workspace, course, context, duplicate)
                .unwrap_err()
                .contains("already contains")
        );
        let new_title_repeated_questions = authored_plan("Quadratics", "Linear");
        assert!(
            install_plan(&workspace, course, context, new_title_repeated_questions)
                .unwrap_err()
                .contains("existing questions")
        );
        let two = install_plan(
            &workspace,
            course,
            context,
            authored_plan("Quadratics", "Quadratic"),
        )
        .unwrap();
        assert!(
            install_plan(
                &workspace,
                course,
                context,
                authored_plan("Polynomials", "Polynomial")
            )
            .unwrap_err()
            .contains("course changed")
        );
        let course_mock = |view: &Value, size| {
            view["activities"]
                .as_array()
                .unwrap()
                .iter()
                .find(|activity| {
                    activity["id"].as_str().unwrap().starts_with("course-mock-")
                        && activity["questionCount"] == size
                })
                .map(|activity| activity["id"].as_str().unwrap().to_owned())
        };
        assert_eq!(course_mock(&two, 20), None, "the course mock waits for three concepts");
        let ctx = generation_context(&workspace, course).unwrap();
        let two = install_plan(
            &workspace,
            course,
            (&ctx.topic, &ctx.syllabus, &ctx.existing_titles),
            authored_plan("Exponentials", "Exponential"),
        )
        .unwrap();
        let mock_id = course_mock(&two, 30).unwrap();
        let started = change(
            &workspace,
            course,
            Some(Action::Start {
                activity_id: mock_id.clone(),
            }),
        )
        .unwrap();
        let running = &started["attempts"][0];
        let ctx = generation_context(&workspace, course).unwrap();
        let three = install_plan(
            &workspace,
            course,
            (&ctx.topic, &ctx.syllabus, &ctx.existing_titles),
            authored_plan("Polynomials", "Polynomial"),
        )
        .unwrap();
        assert_ne!(course_mock(&three, 40).unwrap(), mock_id);
        assert_eq!(course_mock(&three, 30).unwrap(), mock_id);
        assert_eq!(&three["attempts"][0], running);
        assert_eq!(three["concepts"].as_array().unwrap().len(), 4);
        let saved_activities = three["activities"].as_array().unwrap();
        let ids: HashSet<_> = saved_activities
            .iter()
            .map(|activity| activity["id"].as_str().unwrap())
            .collect();
        assert_eq!(ids.len(), saved_activities.len());
        assert!(
            first_activities
                .iter()
                .all(|activity| saved_activities.contains(activity))
        );
    }

    #[test]
    fn disputed_questions_can_be_replaced_once_and_rechecked() {
        let mut plan = authored_plan("Circles", "Circle");
        let all: Vec<usize> = (0..plan.question_count()).collect();
        let disputed = plan.disagreements(&all, &[0; 80]);
        assert_eq!(disputed, [79]);
        assert_eq!(plan.keyed_subset(&disputed)[0]["number"], 80);
        let fix = |number: u64, prompt: &str| {
            json!({"kind": "replace_questions", "draft": {"questions": [{
                "number": number, "prompt": prompt, "choices": ["Yes", "No"], "correct_index": 0,
                "feedback": "Fixed.", "evidence": ["E1"],
                "diagram": {"kind": "geometry", "circle": {"centre": "O", "radius": 2}, "points": [{"name": "A", "angle": 0}]}
            }]}})
        };
        assert!(plan.replace_questions(&[fix(3, "Something else?")], &disputed).is_err());
        assert!(plan.replace_questions(&[fix(80, "Circle question 1?")], &disputed).is_err());
        let invalid_evidence = |labels: Value| json!({"kind":"replace_questions","draft":{"questions":[{
            "number":80,"prompt":"Is OA a radius?","choices":["Yes","No"],"correct_index":0,"feedback":"Fixed.","evidence":labels
        }]}});
        assert!(plan.replace_questions(&[invalid_evidence(json!([]))], &disputed).is_err());
        assert!(plan.replace_questions(&[invalid_evidence(json!(["E2"]))], &disputed).is_err());
        assert_eq!(plan.replace_questions(&[fix(80, "Is OA a radius?")], &disputed).unwrap(), [79]);
        assert!(plan.disagreements(&disputed, &[0]).is_empty());
        assert!(plan.blind_subset(&disputed)[0]["diagram"].is_object());
    }

    #[test]
    fn blind_answers_are_recorded_and_replacements_marked() {
        let mut plan = authored_plan("Circles", "Circle");
        let all: Vec<usize> = (0..plan.question_count()).collect();
        let mut answers = vec![Some(0); 80];
        answers[79] = Some(1);
        answers.truncate(79);
        let disputed = plan.record_blind("Checker A", &all, &answers);
        assert_eq!(disputed, [79]);
        let first = plan.questions().next().unwrap().check.clone().unwrap();
        assert_eq!(first, checks::CheckRecord { checker: "Checker A".into(), blind_answer: Some(0), replaced: false });
        let fix = json!({"kind": "replace_questions", "draft": {"questions": [{
            "number": 80, "prompt": "Is OA a radius?", "choices": ["Yes", "No"], "correct_index": 0, "feedback": "Fixed.", "evidence": ["E1"]
        }]}});
        assert_eq!(plan.replace_questions(&[fix], &disputed).unwrap(), [79]);
        let last = plan.questions().last().unwrap().check.clone().unwrap();
        assert!(last.replaced && last.blind_answer.is_none());
        assert!(plan.record_blind("Checker A", &disputed, &[Some(0)]).is_empty());
        let last = plan.questions().last().unwrap().check.clone().unwrap();
        assert_eq!(last, checks::CheckRecord { checker: "Checker A".into(), blind_answer: Some(0), replaced: true });
    }

    #[test]
    fn generated_course_mock_scores_all_questions_for_each_concept() {
        let dir = tempfile::tempdir().unwrap();
        let workspace = Workspace::open(&dir.path().join("tutorio.db")).unwrap();
        let connection = workspace.connection().unwrap();
        init(&connection).unwrap();
        let course = workspace.create_course("Algebra").unwrap().id;
        install_plan(
            &workspace,
            course,
            ("Algebra", "", &[]),
            authored_plan("Linear", "Linear"),
        )
        .unwrap();
        install_plan(
            &workspace,
            course,
            ("Algebra", "", &["Linear".into()]),
            authored_plan("Quadratic", "Quadratic"),
        )
        .unwrap();
        install_plan(
            &workspace,
            course,
            ("Algebra", "", &["Linear".into(), "Quadratic".into()]),
            authored_plan("Cubic", "Cubic"),
        )
        .unwrap();

        let mut study = read(&connection, course, "Algebra".into()).unwrap();
        let mock_id = study.course_mock_id().unwrap();
        let mock = study
            .activities
            .iter()
            .find(|activity| activity.id == mock_id)
            .unwrap();
        let answers = mock
            .questions
            .iter()
            .take(9)
            .map(|question| Answer {
                question_id: question.id.clone(),
                text: "True".into(),
                images: Vec::new(),
            })
            .collect();
        let now = OffsetDateTime::UNIX_EPOCH;
        study.start(mock_id, now).unwrap();
        let attempt_id = study.attempts.last().unwrap().id;
        study.update(attempt_id, answers, false, true, now).unwrap();
        let attempt = study.attempts.last().unwrap();
        assert_eq!(attempt.score, Some(9));
        assert_eq!(attempt.max_score, 30);
        assert_eq!(
            study.evidence(study.concepts[0].id)[0].outcome,
            Outcome::PartiallyCorrect
        );
        assert_eq!(
            study.evidence(study.concepts[1].id)[0].outcome,
            Outcome::Incorrect
        );
    }

    #[test]
    fn old_two_concept_documents_get_a_mock_without_double_counting_a_question() {
        let dir = tempfile::tempdir().unwrap();
        let workspace = Workspace::open(&dir.path().join("tutorio.db")).unwrap();
        let connection = workspace.connection().unwrap();
        init(&connection).unwrap();
        let course = workspace.create_course("Statistics").unwrap().id;
        let mut document = serde_json::to_value(pilot()).unwrap();
        let activities = document["activities"].as_array_mut().unwrap();
        activities.retain(|activity| !activity["id"].as_str().unwrap().starts_with("course-mock-"));
        for activity in activities {
            activity.as_object_mut().unwrap().remove("mock_concepts");
        }
        for concept in document["concepts"].as_array_mut().unwrap() {
            concept
                .as_object_mut()
                .unwrap()
                .remove("course_exam_question");
        }
        connection
            .execute(
                "INSERT INTO desktop_study (course_id, document) VALUES (?1, ?2)",
                params![course.to_string(), document.to_string()],
            )
            .unwrap();
        let view = change(&workspace, course, None).unwrap();
        let mock = view["activities"]
            .as_array()
            .unwrap()
            .iter()
            .find(|activity| activity["id"].as_str().unwrap().starts_with("course-mock-"))
            .unwrap();
        assert_eq!(mock["questionCount"], 2);
        let mut study = read(&connection, course, "Statistics".into()).unwrap();
        let now = OffsetDateTime::UNIX_EPOCH;
        answer(&mut study, "interval-exam", "It usually grows", false, now);
        study
            .start(mock["id"].as_str().unwrap().into(), now)
            .unwrap();
        study
            .update(
                study.attempts.last().unwrap().id,
                vec![Answer {
                    question_id: "interval-exam".into(),
                    text: "It usually grows".into(),
                    images: Vec::new(),
                }],
                false,
                true,
                now,
            )
            .unwrap();
        let view = study.view(course, "Statistics".into(), now);
        assert_eq!(view["concepts"][0]["attemptCount"], 2);
        assert_eq!(view["concepts"][0]["mastery"], "DEVELOPING");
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
            images: Vec::new(),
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
            images: Vec::new(),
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

    #[test]
    fn image_only_written_assignment_enters_review_and_accepts_visual_evidence() {
        use base64::Engine as _;
        use base64::prelude::BASE64_STANDARD;

        let dir = tempfile::tempdir().unwrap();
        let workspace = Workspace::open(&dir.path().join("tutorio.db")).unwrap();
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

        // Signature plus an empty IEND chunk: stored images are parsed to strip metadata, so a bare signature is refused.
        let png = [
            0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x00, b'I', b'E', b'N', b'D', 0xAE, 0x42,
            0x60, 0x82,
        ];
        let uploaded = attachments::store_inputs(
            &workspace,
            &[attachments::ImageInput {
                id: None,
                name: "handwritten-ci.png".into(),
                mime_type: "image/png".into(),
                data_base64: Some(BASE64_STANDARD.encode(png)),
            }],
            &[],
        )
        .unwrap();

        let started = change(
            &workspace,
            course,
            Some(Action::Start {
                activity_id: "interval-assignment".into(),
            }),
        )
        .unwrap();
        let attempt_id: AttemptId =
            serde_json::from_value(started["attempts"][0]["id"].clone()).unwrap();

        let submitted = change(
            &workspace,
            course,
            Some(Action::Submit {
                attempt_id,
                answers: vec![Answer {
                    question_id: "q1".into(),
                    text: String::new(),
                    images: uploaded,
                }],
                assisted: false,
            }),
        )
        .unwrap();
        assert_eq!(
            submitted["attempts"][0]["feedback"][0]["verdict"],
            "needs_review"
        );

        let ws = written_submission(&workspace, course, attempt_id).unwrap();
        assert_eq!(ws.images.len(), 1);
        let reviewed = apply_written_review(
            &workspace,
            course,
            attempt_id,
            ws,
            vec![
                CriterionReview {
                    met: true,
                    evidence: "Mean sleep μ (from handwritten diagram)".into(),
                    feedback: "Clearly named.".into(),
                },
                CriterionReview {
                    met: true,
                    evidence: "6.8–7.4 hours".into(),
                    feedback: "Interval and units stated.".into(),
                },
                CriterionReview {
                    met: true,
                    evidence: "95% of repeated samples capture μ".into(),
                    feedback: "Coverage explained.".into(),
                },
            ],
        )
        .unwrap();
        assert_eq!(reviewed["attempts"][0]["score"], 3);
    }

    #[test]
    fn saves_notes_before_any_assessment_and_adds_only_the_requested_quiz() {
        let dir = tempfile::tempdir().unwrap();
        let workspace = Workspace::open(&dir.path().join("tutorio.db")).unwrap();
        init(&workspace.connection().unwrap()).unwrap();
        crate::rede_store::init(&workspace).unwrap();
        crate::chat::init(&workspace.connection().unwrap()).unwrap();
        let course = workspace.create_course("Mechanics").unwrap().id;
        let topic = "Forces and motion";
        let items = vec![RoadmapItem {
            title: topic.into(), summary: "Explain motion from forces.".into(),
            subtopics: vec!["Newton's laws".into()],
        }];
        install_roadmap(&workspace, course, ("Mechanics", ""), items).unwrap();
        let context = generation_context(&workspace, course).unwrap();
        let note = json!({"kind": "create_note", "draft": {
            "title": topic, "summary": "Net force determines acceleration.",
            "body": "## Newton's second law\n\nUse force to find acceleration.",
            "example": "Worked example for a moving cart."
        }});
        let view = install_note(&workspace, course, &context, &[note], topic).unwrap();
        assert_eq!(view["roadmap"][0]["generated"], true);
        assert_eq!(view["activities"], json!([]));
        let concept = serde_json::from_value(view["concepts"][0]["id"].clone()).unwrap();
        let assessment = Assessment::Quiz;
        let questions: Vec<Value> = (1..=assessment.count()).map(|n| json!({
            "prompt": format!("Forces problem {n}?"), "choices": ["A", "B"],
            "correct_index": 0, "feedback": "Use the net force.", "evidence": ["E1"]
        })).collect();
        let quiz = json!({"kind": "create_quiz", "draft": {"title": topic, "questions": questions}});
        let source = crate::rede_sources::rede_source_add_impl(&workspace, course, "Forces".into(), "material".into(), "F=ma".into()).unwrap();
        let passage = crate::rede::Passage { source_id: source.id.clone(), revision: 1, position: 0, title: "Forces".into(), kind: "material".into(), section: "Newton".into(), text: "F=ma".into() };
        let guide = crate::rede_sources::rede_sources_impl(&workspace, course).unwrap().into_iter().find(|source| source.kind == "guide").unwrap();
        let guide_ref = crate::rede_sources::PassageRef { source_id: guide.id.clone(), revision: guide.revision, position: 0 };
        let old_guide = crate::rede_sources::load(&workspace, course, &[guide_ref]).unwrap().remove(0);
        let guide_plan = GeneratedPlan::from_assessment(&[quiz.clone()], assessment, topic, assessment.count(), &[("E1".into(), old_guide)]).unwrap();
        let connection = workspace.connection().unwrap();
        let raw: String = connection.query_row("SELECT document FROM desktop_study WHERE course_id=?1", [course.to_string()], |row| row.get(0)).unwrap();
        let mut document: Value = serde_json::from_str(&raw).unwrap();
        document["concepts"][0]["body"] = json!("A changed guide after assessment generation.");
        connection.execute("UPDATE desktop_study SET document=?1 WHERE course_id=?2", params![document.to_string(), course.to_string()]).unwrap();
        assert!(install_assessment(&workspace, course, concept, assessment, guide_plan).unwrap_err().contains("evidence"));
        let stale_plan = GeneratedPlan::from_assessment(&[quiz.clone()], assessment, topic, assessment.count(), &[("E1".into(), passage.clone())]).unwrap();
        crate::rede_sources::rede_source_update_impl(&workspace, course, source.id.clone(), None, None, Some(false)).unwrap();
        assert!(install_assessment(&workspace, course, concept, assessment, stale_plan).unwrap_err().contains("evidence"));
        crate::rede_sources::rede_source_update_impl(&workspace, course, source.id.clone(), None, None, Some(true)).unwrap();
        let mut plan = GeneratedPlan::from_assessment(&[quiz], assessment, topic, assessment.count(), &[("E1".into(), passage.clone())]).unwrap();
        assert!(plan.require_topic_evidence(&["unrelated zirconium".into()], &[("E1".into(), passage.clone())]).is_err());
        // A passage on the topic counts only when a question cites it; the question need not repeat the topic's name.
        assert!(plan.require_topic_evidence(&["Forces".into()], &[("E2".into(), passage.clone())]).is_err());
        assert!(plan.require_topic_evidence(&["Newton".into()], &[("E1".into(), passage.clone())]).is_ok());
        assert!(plan.require_topic_evidence(&["Forces".into()], &[("E1".into(), passage)]).is_ok());
        assert!(!plan.blind_subset(&[0]).to_string().contains("E1"));
        let all: Vec<usize> = (0..assessment.count()).collect();
        let mut answers = vec![Some(0); assessment.count()];
        answers[1] = Some(1);
        assert_eq!(plan.record_blind("Checker A", &all, &answers), [1]);
        let view = install_assessment(&workspace, course, concept, assessment, plan).unwrap();
        let shown = &view["activities"][0]["questions"];
        assert_eq!(shown[0]["answerStatus"]["status"], "verified");
        assert_eq!(shown[1]["answerStatus"]["status"], "disputed");
        assert!(shown[0]["answerStatus"]["checks"].to_string().contains("Blind solve by Checker A"));
        assert!(shown.as_array().unwrap().iter().all(|question| question["answerStatus"].as_object().unwrap().len() == 2
            && question.get("key").is_none() && question.get("check").is_none()));
        assert!(!view.to_string().contains("blind_answer") && !view.to_string().contains("correct_index"));
        assert_eq!(view["activities"].as_array().unwrap().len(), 1);
        assert_eq!(view["activities"][0]["kind"], "quiz");
        assert_eq!(view["activities"][0]["questionCount"], assessment.count());
        assert_eq!(view["concepts"][0]["title"], topic);
        assert!(shown[0].get("evidence").is_none());
        let activity_id = view["activities"][0]["id"].as_str().unwrap().to_owned();
        with_study(&workspace, course, |study, now| {
            study.start(activity_id, now)?;
            let id = study.attempts.last().unwrap().id;
            study.update(id, Vec::new(), false, true, now)?;
            Ok(true)
        }).unwrap();
        let after = change(&workspace, course, None).unwrap();
        assert_eq!(after["activities"][0]["questions"][0]["evidence"][0]["sourceId"], source.id);
        let activity_id = after["activities"][0]["id"].as_str().unwrap().to_owned();
        let retake = with_study(&workspace, course, |study, now| { study.start(activity_id, now)?; Ok(true) }).unwrap();
        assert!(retake["activities"][0]["questions"][0].get("evidence").is_none());
        assert!(assessment_reference(&workspace, course, concept, assessment).is_err());
    }

    #[test]
    fn roadmap_guides_chapter_order_and_deserializes_generate_actions() {
        let bare: Action = serde_json::from_value(json!({"type": "generate"})).unwrap();
        assert!(matches!(bare, Action::Generate { subtopic: None }));
        let targeted: Action = serde_json::from_value(
            json!({"type": "generate", "subtopic": "Action-Reaction Pairs"}),
        )
        .unwrap();
        assert!(
            matches!(targeted, Action::Generate { subtopic: Some(ref s) } if s == "Action-Reaction Pairs")
        );
        let plan_action: Action = serde_json::from_value(json!({"type": "plan_roadmap"})).unwrap();
        assert!(matches!(plan_action, Action::PlanRoadmap));

        let dir = tempfile::tempdir().unwrap();
        let workspace = Workspace::open(&dir.path().join("tutorio.db")).unwrap();
        init(&workspace.connection().unwrap()).unwrap();
        let course = workspace.create_course("Newton's Laws").unwrap().id;
        let roadmap = roadmap_from_artifacts(&[json!({
            "kind": "set_roadmap",
            "draft": {
                "items": [
                    {"title": "Inertial Frames", "summary": "First law and reference frames.", "subtopics": ["Galilean invariance", "Equilibrium", "Inertial observers"]},
                    {"title": "Momentum and F = dp/dt", "summary": "Second law and variable mass.", "subtopics": ["Impulse", "Constant vs variable mass", "Vector resolution"]},
                    {"title": "Action-Reaction Pairs", "summary": "Third law nuances.", "subtopics": ["Force pairs", "Horse-cart paradox", "Internal cancellation"]}
                ]
            }
        })])
        .unwrap();
        let view = install_roadmap(&workspace, course, ("Newton's Laws", ""), roadmap).unwrap();
        assert_eq!(view["roadmap"].as_array().unwrap().len(), 3);
        assert_eq!(view["next"]["roadmapSubtopic"], "Inertial Frames");
        assert_eq!(view["readiness"]["roadmapTotal"], 3);
        assert_eq!(view["readiness"]["roadmapGenerated"], 0);

        let after_ch1 = install_plan(
            &workspace,
            course,
            ("Newton's Laws", "", &[]),
            authored_plan("Inertial Frames", "Frames"),
        )
        .unwrap();
        assert_eq!(after_ch1["roadmap"][0]["generated"], true);
        assert_eq!(after_ch1["roadmap"][1]["generated"], false);
        assert_eq!(after_ch1["readiness"]["roadmapGenerated"], 1);
    }
}

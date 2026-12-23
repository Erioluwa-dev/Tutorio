//! In-app reminders on Today (D-003), ported from the web `apps/web/src/lib/reminders.ts`.
//!
//! Every id carries the day and the content it counts (due count, exam date), so a dismissal hides that
//! reminder until the next day or until what it says changes.

use std::collections::{BTreeSet, HashSet};

use rusqlite::{Connection, params};
use serde::Serialize;
use time::{Date, OffsetDateTime, UtcOffset};

/// Exams this many days away or more get no countdown.
const EXAM_WINDOW_DAYS: i64 = 14;

/// Concepts due for spaced review in one course.
pub struct DueReviews {
    pub course_id: String,
    pub course_title: String,
    pub concepts: Vec<String>,
}

pub struct Exam {
    pub course_id: String,
    pub course_title: String,
    pub date: Date,
}

/// A flashcard deck (one study topic) with cards due now.
pub struct DueDeck {
    pub course_id: String,
    pub concept_id: String,
    pub count: u32,
}

/// Existing data the reminder sources read. Extend this when a new source needs more.
pub struct Input {
    pub today: Date,
    pub due_reviews: Vec<DueReviews>,
    pub exams: Vec<Exam>,
    pub due_decks: Vec<DueDeck>,
    /// Local calendar days with any study activity (submitted attempts, flashcard reviews).
    pub study_days: BTreeSet<Date>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "view", rename_all = "snake_case")]
pub enum Action {
    #[serde(rename_all = "camelCase")]
    Course { course_id: String },
    #[serde(rename_all = "camelCase")]
    Flashcards { course_id: String, concept_id: String },
    /// Today's recommended next step.
    Next,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Reminder {
    pub id: String,
    pub title: String,
    pub detail: String,
    pub action_label: &'static str,
    pub action: Action,
}

#[derive(Debug, PartialEq)]
pub struct Streak {
    pub current: u32,
    pub at_risk: bool,
}

type Source = fn(&Input) -> Vec<Reminder>;

/// The one place to add a reminder source.
pub const SOURCES: [Source; 4] = [due_reviews, flashcards_due, exam_countdown, streak_at_risk];

pub fn collect(input: &Input) -> Vec<Reminder> {
    SOURCES.iter().flat_map(|source| source(input)).collect()
}

fn plural(n: impl std::fmt::Display + PartialEq<u32> + Copy, one: &str, many: &str) -> String {
    format!("{n} {}", if n == 1 { one } else { many })
}

/// One reminder per course with due reviews: Dev Mode has no cross-course review page, so each opens its course.
pub fn due_reviews(input: &Input) -> Vec<Reminder> {
    input
        .due_reviews
        .iter()
        .filter(|course| !course.concepts.is_empty())
        .map(|course| {
            let count = course.concepts.len() as u32;
            let names = course.concepts.iter().take(3).cloned().collect::<Vec<_>>().join(", ");
            let more = if count > 3 { format!(" and {} more", count - 3) } else { String::new() };
            Reminder {
                id: format!("reviews:{}:{}:{count}", course.course_id, input.today),
                title: format!("{} due", plural(count, "review", "reviews")),
                detail: format!("{}: {names}{more}", course.course_title),
                action_label: "Review",
                action: Action::Course { course_id: course.course_id.clone() },
            }
        })
        .collect()
}

/// One reminder for all due cards; it opens the busiest deck so one tap starts the biggest pile.
pub fn flashcards_due(input: &Input) -> Vec<Reminder> {
    let total = input.due_decks.iter().map(|deck| deck.count).sum::<u32>();
    // `max_by_key` keeps the last of equal decks; reversing keeps the first, as the web's reduce does.
    let busiest = input.due_decks.iter().rev().max_by_key(|deck| deck.count);
    match busiest {
        Some(deck) if total > 0 => vec![Reminder {
            id: format!("flashcards:{}:{total}", input.today),
            title: format!("{} due", plural(total, "flashcard", "flashcards")),
            detail: "A few minutes of recall keeps them fresh.".into(),
            action_label: "Review",
            action: Action::Flashcards { course_id: deck.course_id.clone(), concept_id: deck.concept_id.clone() },
        }],
        _ => Vec::new(),
    }
}

/// Exams under 14 days away that have not passed.
pub fn exam_countdown(input: &Input) -> Vec<Reminder> {
    input
        .exams
        .iter()
        .filter_map(|exam| {
            let days = (exam.date - input.today).whole_days();
            if !(0..EXAM_WINDOW_DAYS).contains(&days) {
                return None;
            }
            let when = if days == 0 { "today".into() } else { format!("in {}", plural(days as u32, "day", "days")) };
            Some(Reminder {
                id: format!("exam:{}:{}:{}", exam.course_id, exam.date, input.today),
                title: format!("{} exam {when}", exam.course_title),
                detail: "Practise the topics you are least sure of first.".into(),
                action_label: "Open",
                action: Action::Course { course_id: exam.course_id.clone() },
            })
        })
        .collect()
}

pub fn streak_at_risk(input: &Input) -> Vec<Reminder> {
    let Some(Streak { current, at_risk: true }) = streak(&input.study_days, input.today) else {
        return Vec::new();
    };
    vec![Reminder {
        id: format!("streak:{}:{current}", input.today),
        title: format!("Keep your {current}-day streak"),
        detail: "Answer a question today to keep it going.".into(),
        action_label: "Study",
        // No one course owns the streak, so it takes Today's own next step (the hero action).
        action: Action::Next,
    }]
}

/// Dev Mode keeps no streak counter, so the streak is derived: the run of consecutive study days ending
/// today (safe) or yesterday (at risk until the student studies today).
pub fn streak(days: &BTreeSet<Date>, today: Date) -> Option<Streak> {
    let at_risk = !days.contains(&today);
    let mut day = if at_risk { today.previous_day()? } else { today };
    let mut current = 0;
    while days.contains(&day) {
        current += 1;
        let Some(previous) = day.previous_day() else { break };
        day = previous;
    }
    (current > 0).then_some(Streak { current, at_risk })
}

/// Dismissals older than this are pruned; every id carries its day, so they could never match again.
const DISMISS_KEEP_DAYS: i64 = 30;

pub fn init(connection: &Connection) -> Result<(), String> {
    connection
        .execute_batch(
            "CREATE TABLE IF NOT EXISTS desktop_dismissed_reminders (
                id TEXT PRIMARY KEY,
                dismissed_at INTEGER NOT NULL
            );",
        )
        .map_err(|error| error.to_string())
}

pub fn dismissed(connection: &Connection) -> Result<HashSet<String>, String> {
    let mut statement = connection
        .prepare("SELECT id FROM desktop_dismissed_reminders")
        .map_err(|error| error.to_string())?;
    let rows = statement.query_map([], |row| row.get::<_, String>(0)).map_err(|error| error.to_string())?;
    rows.collect::<Result<_, _>>().map_err(|error| error.to_string())
}

pub fn dismiss(connection: &Connection, id: &str, now: OffsetDateTime) -> Result<(), String> {
    let at = now.unix_timestamp();
    connection
        .execute(
            "INSERT OR REPLACE INTO desktop_dismissed_reminders (id, dismissed_at) VALUES (?1, ?2)",
            params![id, at],
        )
        .and_then(|_| {
            connection.execute(
                "DELETE FROM desktop_dismissed_reminders WHERE dismissed_at < ?1",
                params![at - DISMISS_KEEP_DAYS * 24 * 60 * 60],
            )
        })
        .map(|_| ())
        .map_err(|error| error.to_string())
}

/// When each flashcard was rated; a rating counts as studying that day.
pub fn flashcard_review_times(connection: &Connection) -> Result<Vec<i64>, String> {
    let mut statement = connection
        .prepare("SELECT reviewed_at FROM desktop_flashcard_reviews")
        .map_err(|error| error.to_string())?;
    let rows = statement.query_map([], |row| row.get::<_, i64>(0)).map_err(|error| error.to_string())?;
    rows.collect::<Result<_, _>>().map_err(|error| error.to_string())
}

/// The student's calendar day for a moment, given their UTC offset.
pub fn local_day(at: OffsetDateTime, offset: UtcOffset) -> Date {
    at.to_offset(offset).date()
}

#[cfg(test)]
mod tests {
    use super::*;
    use time::macros::{date, datetime, offset};

    #[test]
    fn dismissals_are_stored_and_old_ones_pruned() {
        let connection = Connection::open_in_memory().unwrap();
        init(&connection).unwrap();
        init(&connection).unwrap();
        dismiss(&connection, "old", datetime!(2026-01-01 0:00 UTC)).unwrap();
        dismiss(&connection, "streak:2026-02-10:3", datetime!(2026-02-10 9:00 UTC)).unwrap();
        dismiss(&connection, "streak:2026-02-10:3", datetime!(2026-02-10 9:05 UTC)).unwrap();
        assert_eq!(dismissed(&connection).unwrap(), HashSet::from(["streak:2026-02-10:3".to_string()]));
    }

    #[test]
    fn local_day_follows_the_student_offset() {
        let at = datetime!(2026-01-01 23:30 UTC);
        assert_eq!(local_day(at, offset!(UTC)), date!(2026 - 01 - 01));
        assert_eq!(local_day(at, offset!(+1)), date!(2026 - 01 - 02));
    }

    const TODAY: Date = date!(2026 - 01 - 01);

    fn input() -> Input {
        Input { today: TODAY, due_reviews: Vec::new(), exams: Vec::new(), due_decks: Vec::new(), study_days: BTreeSet::new() }
    }

    fn reviews(course: &str, names: &[&str]) -> DueReviews {
        DueReviews {
            course_id: course.into(),
            course_title: format!("Course {course}"),
            concepts: names.iter().map(|name| name.to_string()).collect(),
        }
    }

    #[test]
    fn due_reviews_give_one_reminder_per_course_counting_every_due_concept() {
        assert!(due_reviews(&input()).is_empty());
        let mut with = input();
        with.due_reviews = vec![reviews("c1", &["Base case", "Call stack"])];
        let [reminder] = due_reviews(&with).try_into().unwrap();
        assert_eq!(reminder.id, "reviews:c1:2026-01-01:2");
        assert_eq!(reminder.title, "2 reviews due");
        assert_eq!(reminder.detail, "Course c1: Base case, Call stack");
        assert_eq!(reminder.action, Action::Course { course_id: "c1".into() });
        with.due_reviews = vec![reviews("c1", &["Base case"]), reviews("c2", &["A", "B", "C", "D", "E"])];
        let found = due_reviews(&with);
        assert_eq!(found[0].title, "1 review due");
        assert_eq!(found[1].detail, "Course c2: A, B, C and 2 more");
    }

    #[test]
    fn exam_countdown_only_for_exams_under_14_days_away_and_not_passed() {
        let exam = |course: &str, date: Date| Exam { course_id: course.into(), course_title: course.to_uppercase(), date };
        let mut with = input();
        with.exams = vec![
            exam("soon", date!(2026 - 01 - 04)),
            exam("today", date!(2026 - 01 - 01)),
            exam("edge", date!(2026 - 01 - 15)),
            exam("far", date!(2026 - 02 - 01)),
            exam("gone", date!(2025 - 12 - 30)),
        ];
        let found = exam_countdown(&with);
        let ids = found.iter().map(|reminder| reminder.id.as_str()).collect::<Vec<_>>();
        assert_eq!(ids, ["exam:soon:2026-01-04:2026-01-01", "exam:today:2026-01-01:2026-01-01"]);
        assert_eq!(found[0].title, "SOON exam in 3 days");
        assert_eq!(found[0].action, Action::Course { course_id: "soon".into() });
        assert_eq!(found[1].title, "TODAY exam today");
        with.exams = vec![exam("one", date!(2026 - 01 - 02))];
        assert_eq!(exam_countdown(&with)[0].title, "ONE exam in 1 day");
    }

    #[test]
    fn streak_reminder_only_when_the_streak_is_at_risk() {
        let mut with = input();
        assert!(streak_at_risk(&with).is_empty());
        with.study_days = [date!(2025 - 12 - 29), date!(2025 - 12 - 30), date!(2025 - 12 - 31)].into();
        let [reminder] = streak_at_risk(&with).try_into().unwrap();
        assert_eq!(reminder.id, "streak:2026-01-01:3");
        assert_eq!(reminder.title, "Keep your 3-day streak");
        with.study_days.insert(TODAY);
        assert!(streak_at_risk(&with).is_empty());
    }

    #[test]
    fn streak_counts_consecutive_days_ending_today_or_yesterday() {
        let days: BTreeSet<Date> = [date!(2025 - 12 - 27), date!(2025 - 12 - 30), date!(2025 - 12 - 31)].into();
        assert_eq!(streak(&days, TODAY), Some(Streak { current: 2, at_risk: true }));
        let mut studied = days.clone();
        studied.insert(TODAY);
        assert_eq!(streak(&studied, TODAY), Some(Streak { current: 3, at_risk: false }));
        assert_eq!(streak(&[date!(2025 - 12 - 30)].into(), TODAY), None);
        assert_eq!(streak(&BTreeSet::new(), TODAY), None);
    }

    #[test]
    fn due_flashcards_give_one_reminder_with_the_total_opening_the_busiest_deck() {
        let deck = |course: &str, concept: &str, count| DueDeck { course_id: course.into(), concept_id: concept.into(), count };
        assert!(flashcards_due(&input()).is_empty());
        let mut with = input();
        with.due_decks = vec![deck("c1", "k1", 3), deck("c2", "k2", 9), deck("c1", "k3", 0)];
        let [reminder] = flashcards_due(&with).try_into().unwrap();
        assert_eq!(reminder.id, "flashcards:2026-01-01:12");
        assert_eq!(reminder.title, "12 flashcards due");
        assert_eq!(reminder.action, Action::Flashcards { course_id: "c2".into(), concept_id: "k2".into() });
        with.due_decks = vec![deck("c1", "k1", 1)];
        assert_eq!(flashcards_due(&with)[0].title, "1 flashcard due");
        with.due_decks = vec![deck("c1", "k1", 0)];
        assert!(flashcards_due(&with).is_empty());
    }

    #[test]
    fn the_sources_are_collected_in_order() {
        let mut with = input();
        with.due_reviews = vec![reviews("c1", &["A"])];
        with.exams = vec![Exam { course_id: "c1".into(), course_title: "C1".into(), date: TODAY }];
        with.due_decks = vec![DueDeck { course_id: "c1".into(), concept_id: "k".into(), count: 2 }];
        with.study_days = [date!(2025 - 12 - 31)].into();
        let ids = collect(&with).into_iter().map(|reminder| reminder.id).collect::<Vec<_>>();
        assert_eq!(ids, ["reviews:c1:2026-01-01:1", "flashcards:2026-01-01:2", "exam:c1:2026-01-01:2026-01-01", "streak:2026-01-01:1"]);
    }

    #[test]
    fn reminders_serialise_with_an_action_the_ui_can_open() {
        let reminder = Reminder {
            id: "x".into(),
            title: "t".into(),
            detail: "d".into(),
            action_label: "Review",
            action: Action::Flashcards { course_id: "c".into(), concept_id: "k".into() },
        };
        assert_eq!(
            serde_json::to_value(reminder).unwrap(),
            serde_json::json!({"id":"x","title":"t","detail":"d","actionLabel":"Review",
                "action":{"view":"flashcards","courseId":"c","conceptId":"k"}})
        );
    }
}

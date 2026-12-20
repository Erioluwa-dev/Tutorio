//! Flashcards (D-004): an SM-2 style spaced-repetition schedule, the same rule as the web `scheduleFlashcard`
//! in packages/core/src/flashcard.ts. Flashcards are a recall aid built from a study topic's saved notes; they
//! never feed mastery, so the schedule only decides when a card is next due.

use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use time::format_description::well_known::Rfc3339;
use time::{Duration, OffsetDateTime};

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Rating {
    Again,
    Hard,
    Good,
    Easy,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct CardState {
    pub ease: f64,
    pub interval_days: i64,
    pub reps: i64,
    pub lapses: i64,
    pub due_at: OffsetDateTime,
}

pub const START_EASE: f64 = 2.5;
pub const MIN_EASE: f64 = 1.3;
/// A failed card comes back within the same sitting.
pub const RELEARN_MINUTES: i64 = 10;

/// A card that has never been reviewed: due now.
pub fn new_state(now: OffsetDateTime) -> CardState {
    CardState { ease: START_EASE, interval_days: 0, reps: 0, lapses: 0, due_at: now }
}

/// The next state after one review. Pure: same input, same output.
pub fn schedule(state: &CardState, rating: Rating, now: OffsetDateTime) -> CardState {
    if rating == Rating::Again {
        return CardState {
            ease: clamp_ease(state.ease - 0.2),
            interval_days: 0,
            reps: 0,
            lapses: if state.reps > 0 { state.lapses + 1 } else { state.lapses },
            due_at: now + Duration::minutes(RELEARN_MINUTES),
        };
    }
    let ease = clamp_ease(state.ease + match rating {
        Rating::Hard => -0.15,
        Rating::Easy => 0.15,
        _ => 0.0,
    });
    let interval = state.interval_days as f64;
    let interval_days = match (state.reps, rating) {
        (0, Rating::Easy) => 4,
        (0, _) => 1,
        (1, Rating::Hard) => 3,
        (1, Rating::Easy) => 8,
        (1, _) => 6,
        (_, Rating::Hard) => (state.interval_days + 1).max((interval * HARD_FACTOR).round() as i64),
        (_, Rating::Easy) => (interval * ease * EASY_BONUS).round() as i64,
        _ => (interval * ease).round() as i64,
    }
    .max(1);
    CardState {
        ease,
        interval_days,
        reps: state.reps + 1,
        lapses: state.lapses,
        due_at: now + Duration::days(interval_days),
    }
}

const EASY_BONUS: f64 = 1.3;
const HARD_FACTOR: f64 = 1.2;

fn clamp_ease(ease: f64) -> f64 {
    ((ease * 100.0).round() / 100.0).max(MIN_EASE)
}

/// Creates the card and review tables in the local workspace database. Cards are keyed by course and study topic.
pub fn init(connection: &Connection) -> Result<(), String> {
    connection
        .execute_batch(
            "CREATE TABLE IF NOT EXISTS desktop_flashcards (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                course_id TEXT NOT NULL,
                concept_id TEXT NOT NULL,
                front TEXT NOT NULL,
                back TEXT NOT NULL,
                quote TEXT NOT NULL,
                ease REAL NOT NULL,
                interval_days INTEGER NOT NULL,
                reps INTEGER NOT NULL,
                lapses INTEGER NOT NULL,
                due_at INTEGER NOT NULL,
                created_at INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS desktop_flashcards_deck ON desktop_flashcards (course_id, concept_id, due_at);
            CREATE TABLE IF NOT EXISTS desktop_flashcard_reviews (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                card_id INTEGER NOT NULL REFERENCES desktop_flashcards (id) ON DELETE CASCADE,
                course_id TEXT NOT NULL,
                concept_id TEXT NOT NULL,
                rating TEXT NOT NULL,
                reviewed_at INTEGER NOT NULL,
                next_due_at INTEGER NOT NULL
            );",
        )
        .map_err(|error| error.to_string())
}

/// Most cards one `create_flashcards` call may write.
pub const FLASHCARD_MAX: usize = 30;
/// Longest front, back or quote.
pub const FLASHCARD_TEXT_MAX: usize = 1000;

/// The cards from the tutor's `create_flashcards` draft for this topic whose quote appears in the topic's saved
/// notes (whitespace normalised). Cards whose quote is not found are dropped; an error if none survive.
pub fn quoted_cards(artifacts: &[Value], title: &str, notes: &str) -> Result<Vec<NewCard>, String> {
    let draft = artifacts.iter().rev()
        .find(|item| item["kind"] == "create_flashcards" && item["draft"]["title"] == title)
        .map(|item| &item["draft"])
        .ok_or("The tutor did not write flashcards for this topic.")?;
    let cards: Vec<NewCard> = serde_json::from_value(draft["cards"].clone())
        .map_err(|_| "The tutor returned incomplete flashcards.")?;
    let notes = squash(notes);
    let kept: Vec<NewCard> = cards.into_iter()
        .filter(|card| {
            let quote = squash(&card.quote);
            !quote.is_empty() && !card.front.trim().is_empty() && !card.back.trim().is_empty() && notes.contains(&quote)
        })
        .take(FLASHCARD_MAX)
        .collect();
    if kept.is_empty() {
        return Err("None of the flashcards quoted the saved notes, so none were kept. Try again.".into());
    }
    Ok(kept)
}

fn squash(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
pub struct NewCard {
    pub front: String,
    pub back: String,
    pub quote: String,
}

/// Saves new cards for one study topic, all due now. Returns how many were saved.
pub fn add_cards(
    connection: &mut Connection,
    course_id: &str,
    concept_id: &str,
    cards: &[NewCard],
    now: OffsetDateTime,
) -> Result<usize, String> {
    let tx = connection.transaction().map_err(|error| error.to_string())?;
    let start = new_state(now);
    for card in cards {
        tx.execute(
            "INSERT INTO desktop_flashcards
                (course_id, concept_id, front, back, quote, ease, interval_days, reps, lapses, due_at, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?10)",
            params![course_id, concept_id, card.front, card.back, card.quote, start.ease,
                start.interval_days, start.reps, start.lapses, now.unix_timestamp()],
        )
        .map_err(|error| error.to_string())?;
    }
    tx.commit().map_err(|error| error.to_string())?;
    Ok(cards.len())
}

/// One deck per study topic in the course: card count, cards due now and when the next one is due.
pub fn decks(connection: &Connection, course_id: &str, now: OffsetDateTime) -> Result<Vec<Value>, String> {
    let mut statement = connection
        .prepare(
            "SELECT concept_id, COUNT(*), SUM(due_at <= ?2), MIN(due_at) FROM desktop_flashcards
             WHERE course_id = ?1 GROUP BY concept_id ORDER BY MIN(created_at)",
        )
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map(params![course_id, now.unix_timestamp()], |row| {
            Ok(json!({
                "concept_id": row.get::<_, String>(0)?,
                "cards": row.get::<_, i64>(1)?,
                "due": row.get::<_, i64>(2)?,
                "next_due_at": timestamp(row.get(3)?),
            }))
        })
        .map_err(|error| error.to_string())?;
    rows.collect::<Result<_, _>>().map_err(|error| error.to_string())
}

/// The card in one deck that is most overdue, if any is due now; otherwise when the next card is due.
pub fn next_due(
    connection: &Connection,
    course_id: &str,
    concept_id: &str,
    now: OffsetDateTime,
) -> Result<Value, String> {
    let card = connection
        .query_row(
            "SELECT id, front, back, quote, reps, interval_days, due_at FROM desktop_flashcards
             WHERE course_id = ?1 AND concept_id = ?2 AND due_at <= ?3 ORDER BY due_at, id LIMIT 1",
            params![course_id, concept_id, now.unix_timestamp()],
            |row| {
                Ok(json!({
                    "id": row.get::<_, i64>(0)?, "front": row.get::<_, String>(1)?,
                    "back": row.get::<_, String>(2)?, "quote": row.get::<_, String>(3)?,
                    "reps": row.get::<_, i64>(4)?, "interval_days": row.get::<_, i64>(5)?,
                    "due_at": timestamp(row.get(6)?),
                }))
            },
        )
        .optional()
        .map_err(|error| error.to_string())?;
    let next: Option<i64> = connection
        .query_row(
            "SELECT MIN(due_at) FROM desktop_flashcards WHERE course_id = ?1 AND concept_id = ?2",
            params![course_id, concept_id],
            |row| row.get(0),
        )
        .map_err(|error| error.to_string())?;
    Ok(json!({ "card": card, "next_due_at": next.map(timestamp) }))
}

/// Applies one rating to a card of this course, logs the review and returns the card's new due time.
pub fn record(
    connection: &mut Connection,
    course_id: &str,
    card_id: i64,
    rating: Rating,
    now: OffsetDateTime,
) -> Result<Value, String> {
    let tx = connection.transaction().map_err(|error| error.to_string())?;
    let (concept_id, state) = tx
        .query_row(
            "SELECT concept_id, ease, interval_days, reps, lapses, due_at FROM desktop_flashcards
             WHERE id = ?1 AND course_id = ?2",
            params![card_id, course_id],
            |row| {
                Ok((row.get::<_, String>(0)?, CardState {
                    ease: row.get(1)?,
                    interval_days: row.get(2)?,
                    reps: row.get(3)?,
                    lapses: row.get(4)?,
                    due_at: OffsetDateTime::from_unix_timestamp(row.get(5)?).unwrap_or(now),
                }))
            },
        )
        .optional()
        .map_err(|error| error.to_string())?
        .ok_or("This flashcard no longer exists.")?;
    let next = schedule(&state, rating, now);
    tx.execute(
        "UPDATE desktop_flashcards SET ease = ?2, interval_days = ?3, reps = ?4, lapses = ?5, due_at = ?6 WHERE id = ?1",
        params![card_id, next.ease, next.interval_days, next.reps, next.lapses, next.due_at.unix_timestamp()],
    )
    .map_err(|error| error.to_string())?;
    tx.execute(
        "INSERT INTO desktop_flashcard_reviews (card_id, course_id, concept_id, rating, reviewed_at, next_due_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![card_id, course_id, concept_id, rating.label(), now.unix_timestamp(), next.due_at.unix_timestamp()],
    )
    .map_err(|error| error.to_string())?;
    tx.commit().map_err(|error| error.to_string())?;
    Ok(json!({ "card_id": card_id, "due_at": timestamp(next.due_at.unix_timestamp()), "interval_days": next.interval_days }))
}

impl Rating {
    fn label(self) -> &'static str {
        match self {
            Rating::Again => "again",
            Rating::Hard => "hard",
            Rating::Good => "good",
            Rating::Easy => "easy",
        }
    }
}

fn timestamp(at: i64) -> Option<String> {
    OffsetDateTime::from_unix_timestamp(at).ok().and_then(|at| at.format(&Rfc3339).ok())
}

#[cfg(test)]
mod tests {
    use super::*;
    use time::macros::datetime;

    const NOW: OffsetDateTime = datetime!(2026-12-18 10:00 UTC);

    fn reviewed() -> CardState {
        CardState { ease: 2.5, interval_days: 6, reps: 2, lapses: 0, due_at: NOW }
    }

    fn close(a: f64, b: f64) -> bool {
        (a - b).abs() < 0.005
    }

    #[test]
    fn new_card_is_due_immediately_with_default_ease() {
        assert_eq!(new_state(NOW), CardState { ease: 2.5, interval_days: 0, reps: 0, lapses: 0, due_at: NOW });
    }

    #[test]
    fn again_on_a_new_card_does_not_count_a_lapse_and_returns_in_ten_minutes() {
        let s = schedule(&new_state(NOW), Rating::Again, NOW);
        assert_eq!((s.reps, s.lapses, s.interval_days), (0, 0, 0));
        assert_eq!(s.due_at, NOW + Duration::minutes(10));
        assert!(close(s.ease, 2.3));
    }

    #[test]
    fn again_on_a_learned_card_counts_a_lapse_and_resets_the_interval() {
        let s = schedule(&CardState { reps: 4, interval_days: 20, ..reviewed() }, Rating::Again, NOW);
        assert_eq!((s.lapses, s.reps, s.interval_days), (1, 0, 0));
        assert!(close(s.ease, 2.3));
    }

    #[test]
    fn good_goes_one_day_then_six_then_interval_times_ease() {
        let first = schedule(&new_state(NOW), Rating::Good, NOW);
        assert_eq!((first.interval_days, first.reps), (1, 1));
        assert_eq!(first.due_at, NOW + Duration::days(1));
        let second = schedule(&first, Rating::Good, NOW);
        assert_eq!(second.interval_days, 6);
        let third = schedule(&second, Rating::Good, NOW);
        assert_eq!(third.interval_days, 15);
        assert!(close(third.ease, 2.5));
    }

    #[test]
    fn hard_lowers_ease_and_grows_the_interval_slowly() {
        let s = schedule(&reviewed(), Rating::Hard, NOW);
        assert!(close(s.ease, 2.35));
        assert_eq!((s.interval_days, s.reps), (7, 3));
    }

    #[test]
    fn easy_raises_ease_and_adds_a_bonus() {
        let s = schedule(&reviewed(), Rating::Easy, NOW);
        assert!(close(s.ease, 2.65));
        assert_eq!(s.interval_days, (6.0_f64 * 2.65 * 1.3).round() as i64);
        assert_eq!(s.due_at, NOW + Duration::days(s.interval_days));
    }

    #[test]
    fn easy_on_a_new_card_jumps_to_four_days() {
        assert_eq!(schedule(&new_state(NOW), Rating::Easy, NOW).interval_days, 4);
    }

    #[test]
    fn ease_never_drops_below_the_floor() {
        let mut s = CardState { ease: MIN_EASE, ..reviewed() };
        s = schedule(&s, Rating::Again, NOW);
        s = schedule(&s, Rating::Hard, NOW);
        assert_eq!(s.ease, MIN_EASE);
    }

    #[test]
    fn does_not_change_its_input() {
        let input = reviewed();
        let copy = input;
        schedule(&input, Rating::Easy, NOW);
        assert_eq!(input, copy);
    }

    fn card(front: &str) -> NewCard {
        NewCard { front: front.into(), back: "answer".into(), quote: "a quote".into() }
    }

    fn store() -> Connection {
        let connection = Connection::open_in_memory().unwrap();
        init(&connection).unwrap();
        init(&connection).unwrap();
        connection
    }

    #[test]
    fn decks_count_due_cards_per_topic_and_course() {
        let mut db = store();
        add_cards(&mut db, "course", "topic-a", &[card("one"), card("two")], NOW).unwrap();
        add_cards(&mut db, "course", "topic-b", &[card("three")], NOW).unwrap();
        add_cards(&mut db, "other", "topic-c", &[card("four")], NOW).unwrap();
        let decks = decks(&db, "course", NOW).unwrap();
        assert_eq!(decks.len(), 2);
        assert_eq!((decks[0]["concept_id"].as_str(), decks[0]["cards"].as_i64(), decks[0]["due"].as_i64()),
            (Some("topic-a"), Some(2), Some(2)));
        assert_eq!(decks[1]["cards"], 1);
    }

    #[test]
    fn a_rating_reschedules_the_card_and_logs_the_review() {
        let mut db = store();
        add_cards(&mut db, "course", "topic", &[card("one"), card("two")], NOW).unwrap();
        let first = next_due(&db, "course", "topic", NOW).unwrap();
        let id = first["card"]["id"].as_i64().unwrap();
        assert_eq!(first["card"]["front"], "one");
        let result = record(&mut db, "course", id, Rating::Good, NOW).unwrap();
        assert_eq!(result["interval_days"], 1);
        assert_eq!(next_due(&db, "course", "topic", NOW).unwrap()["card"]["front"], "two");
        let reviews: i64 = db.query_row("SELECT COUNT(*) FROM desktop_flashcard_reviews WHERE rating = 'good'", [], |r| r.get(0)).unwrap();
        assert_eq!(reviews, 1);
        assert_eq!(decks(&db, "course", NOW).unwrap()[0]["due"], 1);
        assert!(record(&mut db, "other", id, Rating::Good, NOW).is_err(), "a card is only rated within its course");
    }

    #[test]
    fn with_nothing_due_the_next_due_time_is_given() {
        let mut db = store();
        add_cards(&mut db, "course", "topic", &[card("one")], NOW).unwrap();
        let id = next_due(&db, "course", "topic", NOW).unwrap()["card"]["id"].as_i64().unwrap();
        record(&mut db, "course", id, Rating::Easy, NOW).unwrap();
        let next = next_due(&db, "course", "topic", NOW).unwrap();
        assert!(next["card"].is_null());
        assert_eq!(next["next_due_at"], "2026-12-22T10:00:00Z");
    }

    #[test]
    fn only_cards_quoting_the_notes_survive() {
        let notes = "## Sampling\n\nA sample is a\n  subset of the population.";
        let artifacts = [json!({"kind": "create_flashcards", "draft": {"title": "Sampling", "cards": [
            {"front": "What is a sample?", "back": "A subset", "quote": "A sample is a subset of the population."},
            {"front": "Invented?", "back": "Yes", "quote": "Samples are always random."},
        ]}})];
        let kept = quoted_cards(&artifacts, "Sampling", notes).unwrap();
        assert_eq!(kept.len(), 1);
        assert_eq!(kept[0].front, "What is a sample?");
        assert!(quoted_cards(&artifacts, "Other topic", notes).is_err());
        let none = [json!({"kind": "create_flashcards", "draft": {"title": "Sampling", "cards": [
            {"front": "Invented?", "back": "Yes", "quote": "Samples are always random."},
        ]}})];
        assert!(quoted_cards(&none, "Sampling", notes).is_err());
    }
}

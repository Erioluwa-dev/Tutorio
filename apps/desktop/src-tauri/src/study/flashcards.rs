//! Flashcards (D-004): an SM-2 style spaced-repetition schedule, the same rule as the web `scheduleFlashcard`
//! in packages/core/src/flashcard.ts. Flashcards are a recall aid built from a study topic's saved notes; they
//! never feed mastery, so the schedule only decides when a card is next due.

use serde::{Deserialize, Serialize};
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
}

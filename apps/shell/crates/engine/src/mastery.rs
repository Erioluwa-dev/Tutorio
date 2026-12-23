use contracts::{AttemptId, ConceptId, ConceptState, MasteryState, Outcome};
use time::{Duration, OffsetDateTime};

use crate::evidence::{evidence_sentence, summarize_evidence};

/// Days to wait before each review of a PROFICIENT concept: the first review (which earns
/// MASTERED) is 7 days after PROFICIENT, then the gap widens after every passed review.
pub const REVIEW_INTERVAL_DAYS: [i64; 3] = [7, 21, 60];

/// After a missed review the concept comes back this soon, while the slip is fresh.
pub const RELEARN_DAYS: i64 = 1;

/// One graded attempt reduced to what the mastery rules read. The store builds these from
/// `Attempt`s plus the exercise they targeted (role and variant group).
#[derive(Clone, Debug, PartialEq)]
pub struct EvidenceAttempt {
    pub id: AttemptId,
    pub outcome: Outcome,
    pub hints_used: u8,
    /// Attempts at the same exercise share a group; "two independent groups" needs two exercises.
    pub variant_group: String,
    pub is_transfer: bool,
    pub at: OffsetDateTime,
}

pub(crate) fn counts(a: &EvidenceAttempt) -> bool {
    a.outcome != Outcome::InsufficientEvidence
}

pub(crate) fn independent(a: &EvidenceAttempt) -> bool {
    a.hints_used <= 1
}

fn rank(s: MasteryState) -> i8 {
    match s {
        MasteryState::Unknown => 0,
        MasteryState::Introduced => 1,
        MasteryState::Developing => 2,
        MasteryState::Proficient => 3,
        MasteryState::Mastered => 4,
        MasteryState::Regressed => -1,
    }
}

fn interval(passes: usize) -> Duration {
    let i = passes.min(REVIEW_INTERVAL_DAYS.len() - 1);
    Duration::days(REVIEW_INTERVAL_DAYS[i])
}

/// Attempts that may count as evidence after the full-solution lockout. Contract hints stop at
/// level 3, so the lockout only matters if a future hint level >= 5 (full solution) is added;
/// it is ported so the rules stay identical to `mastery.ts`.
fn evidence_window<'a, 'b>(counted: &'b [&'a EvidenceAttempt]) -> &'b [&'a EvidenceAttempt] {
    let Some(lock) = counted.iter().rposition(|a| a.hints_used >= 5) else {
        return counted;
    };
    let unlocked = counted[lock + 1..]
        .iter()
        .any(|a| a.outcome == Outcome::Correct && independent(a));
    if unlocked { counted } else { &[] }
}

fn evaluate(counted: &[&EvidenceAttempt], taught: bool) -> MasteryState {
    let window = evidence_window(counted);
    let correct: Vec<&EvidenceAttempt> = window
        .iter()
        .copied()
        .filter(|a| a.outcome == Outcome::Correct && a.hints_used <= 4)
        .collect();
    let indep: Vec<&EvidenceAttempt> = correct.iter().copied().filter(|a| independent(a)).collect();
    let latest_decisive = counted
        .iter()
        .rfind(|a| matches!(a.outcome, Outcome::Correct | Outcome::Incorrect));

    if latest_decisive.map(|a| a.outcome) != Some(Outcome::Incorrect) {
        for t in indep.iter().filter(|a| a.is_transfer) {
            if indep.iter().any(|o| o.variant_group != t.variant_group) {
                return MasteryState::Proficient;
            }
        }
    }
    if !correct.is_empty() {
        return MasteryState::Developing;
    }
    if taught || !counted.is_empty() {
        return MasteryState::Introduced;
    }
    MasteryState::Unknown
}

/// Index into `counted` where the most recent regression (two consecutive decisive incorrects;
/// partial answers neither extend nor break the streak) completed.
fn regression_point(counted: &[&EvidenceAttempt]) -> Option<usize> {
    let mut prev_incorrect = false;
    let mut last = None;
    for (i, a) in counted.iter().enumerate() {
        if a.outcome == Outcome::PartiallyCorrect {
            continue;
        }
        let incorrect = a.outcome == Outcome::Incorrect;
        if incorrect && prev_incorrect {
            last = Some(i);
        }
        prev_incorrect = incorrect;
    }
    last
}

fn since_regression<'a, 'b>(counted: &'b [&'a EvidenceAttempt]) -> &'b [&'a EvidenceAttempt] {
    match regression_point(counted) {
        Some(p) => &counted[p + 1..],
        None => counted,
    }
}

fn counted_refs(attempts: &[EvidenceAttempt]) -> Vec<&EvidenceAttempt> {
    attempts.iter().filter(|a| counts(a)).collect()
}

#[derive(Clone, Debug, PartialEq)]
pub struct ReviewSchedule {
    /// Independent correct attempts made at or after their due time, oldest first.
    pub passed_review_ids: Vec<AttemptId>,
    pub next_due_at: OffsetDateTime,
}

/// Review chain: due 7 days after the attempt that made the concept PROFICIENT, then each
/// independent correct attempt made once due pushes the next review further out. A decisive
/// miss once due is a lapse: the concept returns after `RELEARN_DAYS`, and the pass that
/// repairs it only restarts the ladder (it is not a review pass), so MASTERED cannot be earned
/// the day after a slip. `None` when the attempts never reached PROFICIENT.
pub fn review_schedule(attempts: &[EvidenceAttempt]) -> Option<ReviewSchedule> {
    schedule_of(&counted_refs(attempts))
}

fn schedule_of(counted: &[&EvidenceAttempt]) -> Option<ReviewSchedule> {
    let entry = (0..counted.len())
        .find(|&i| evaluate(&counted[..=i], false) == MasteryState::Proficient)?;
    let mut due = counted[entry].at + interval(0);
    let mut step = 0usize;
    let mut relearning = false;
    let mut passed = Vec::new();
    for a in &counted[entry + 1..] {
        if a.at < due {
            continue;
        }
        if a.outcome == Outcome::Correct && independent(a) {
            if relearning {
                relearning = false;
                step = 0;
                due = a.at + interval(0);
            } else {
                passed.push(a.id);
                step += 1;
                due = a.at + interval(step);
            }
        } else if a.outcome == Outcome::Incorrect {
            relearning = true;
            passed.clear();
            due = a.at + Duration::days(RELEARN_DAYS);
        }
    }
    Some(ReviewSchedule {
        passed_review_ids: passed,
        next_due_at: due,
    })
}

/// When the next review is due; `None` unless the concept is PROFICIENT or MASTERED.
pub fn next_review_at(state: MasteryState, attempts: &[EvidenceAttempt]) -> Option<OffsetDateTime> {
    if !matches!(state, MasteryState::Proficient | MasteryState::Mastered) {
        return None;
    }
    let counted = counted_refs(attempts);
    schedule_of(since_regression(&counted)).map(|s| s.next_due_at)
}

/// One transition of the mastery machine given the attempts so far (port of `computeMastery`).
fn capped_step(
    from: MasteryState,
    taught: bool,
    counted: &[&EvidenceAttempt],
    capped: bool,
) -> MasteryState {
    let next = step(from, taught, counted);
    if !capped {
        return next;
    }
    match from {
        MasteryState::Proficient | MasteryState::Mastered if next == MasteryState::Regressed => {
            next
        }
        MasteryState::Proficient | MasteryState::Mastered | MasteryState::Regressed => from,
        _ if rank(next) > rank(MasteryState::Developing) => MasteryState::Developing,
        _ => next,
    }
}

fn step(from: MasteryState, taught: bool, counted: &[&EvidenceAttempt]) -> MasteryState {
    match from {
        MasteryState::Regressed => {
            if evaluate(since_regression(counted), false) == MasteryState::Proficient {
                MasteryState::Proficient
            } else {
                from
            }
        }
        MasteryState::Proficient | MasteryState::Mastered => {
            let decisive: Vec<&EvidenceAttempt> = counted
                .iter()
                .copied()
                .filter(|a| a.outcome != Outcome::PartiallyCorrect)
                .collect();
            if decisive.len() >= 2
                && decisive[decisive.len() - 2..]
                    .iter()
                    .all(|a| a.outcome == Outcome::Incorrect)
            {
                return MasteryState::Regressed;
            }
            let passed = if from == MasteryState::Proficient {
                schedule_of(since_regression(counted))
                    .and_then(|s| s.passed_review_ids.first().copied())
            } else {
                None
            };
            let latest_decisive = counted
                .iter()
                .rfind(|a| matches!(a.outcome, Outcome::Correct | Outcome::Incorrect));
            if passed.is_some() && latest_decisive.map(|a| a.outcome) != Some(Outcome::Incorrect) {
                return MasteryState::Mastered;
            }
            from
        }
        _ => {
            let to = evaluate(counted, taught);
            // State never decreases outside REGRESSED, e.g. when a lockout hides earlier evidence.
            if rank(to) > rank(from) { to } else { from }
        }
    }
}

/// Replays `attempts` (oldest first) through the mastery rules and describes the result.
///
/// The TS rules are incremental (each new attempt moves the stored state), so state is folded
/// over every prefix of the history; the result is the same as if the state had been updated
/// after each graded attempt. `taught` is whether a lesson exists for the concept.
/// `InsufficientEvidence` attempts are ignored entirely. `now` only shapes the evidence text
/// (whether a review is due); it never changes the state.
pub fn compute_mastery(
    concept: ConceptId,
    taught: bool,
    attempts: &[EvidenceAttempt],
    open_misconceptions: Vec<String>,
    now: OffsetDateTime,
) -> ConceptState {
    compute_mastery_with_diagnostics(concept, taught, attempts, &[], open_misconceptions, now)
}

/// Like [`compute_mastery`], but the transition made by each attempt in `diagnostic` is capped:
/// a diagnostic answer only steers the plan, so it never lifts the state above DEVELOPING (no
/// PROFICIENT, no MASTERED, no recovery from REGRESSED). A fall into REGRESSED still applies, and
/// the attempt still counts as evidence for later, uncapped transitions.
pub fn compute_mastery_with_diagnostics(
    concept: ConceptId,
    taught: bool,
    attempts: &[EvidenceAttempt],
    diagnostic: &[AttemptId],
    open_misconceptions: Vec<String>,
    now: OffsetDateTime,
) -> ConceptState {
    let counted = counted_refs(attempts);
    let mut state = step(MasteryState::Unknown, taught, &[]);
    for end in 1..=counted.len() {
        let capped = diagnostic.contains(&counted[end - 1].id);
        state = capped_step(state, taught, &counted[..end], capped);
    }
    let next_review = next_review_at(state, attempts);
    let mut evidence = evidence_sentence(&summarize_evidence(attempts));
    if let Some(due) = next_review {
        if due <= now {
            evidence.push_str(" A review is due now.");
        } else {
            let days = ((due - now).whole_seconds() + 86_399) / 86_400;
            evidence.push_str(&format!(" Next review in {days} day(s)."));
        }
    }
    ConceptState {
        concept,
        state,
        next_review_at: next_review,
        open_misconceptions,
        evidence,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use Outcome::*;
    use time::macros::datetime;

    const T0: OffsetDateTime = datetime!(2026-01-01 00:00:00 UTC);

    fn t(days: f64) -> OffsetDateTime {
        T0 + Duration::seconds((days * 86_400.0) as i64)
    }

    /// Builds attempts like the TS helpers: `seq` ones are one second apart, `day` ones sit on
    /// a given day offset.
    struct B {
        n: i64,
    }
    impl B {
        fn new() -> Self {
            Self { n: 0 }
        }
        fn mk(
            &mut self,
            at: OffsetDateTime,
            outcome: Outcome,
            group: &str,
            hints: u8,
            transfer: bool,
        ) -> EvidenceAttempt {
            self.n += 1;
            EvidenceAttempt {
                id: AttemptId::new(),
                outcome,
                hints_used: hints,
                variant_group: group.to_string(),
                is_transfer: transfer,
                at,
            }
        }
        fn seq(&mut self, outcome: Outcome, group: &str) -> EvidenceAttempt {
            self.seq_with(outcome, group, 0, false)
        }
        fn seq_with(
            &mut self,
            outcome: Outcome,
            group: &str,
            hints: u8,
            transfer: bool,
        ) -> EvidenceAttempt {
            let at = T0 + Duration::seconds(self.n + 1);
            self.mk(at, outcome, group, hints, transfer)
        }
        fn day(
            &mut self,
            day: f64,
            outcome: Outcome,
            group: &str,
            hints: u8,
            transfer: bool,
        ) -> EvidenceAttempt {
            self.mk(t(day), outcome, group, hints, transfer)
        }
    }

    #[test]
    fn diagnostic_evidence_cannot_lift_mastery_past_developing() {
        let mut b = B::new();
        let quiz = b.seq_with(Correct, "quiz", 0, true);
        let diagnostic = b.seq(Correct, "diagnostic");
        let attempts = [quiz, diagnostic.clone()];
        let uncapped = compute_mastery(ConceptId::new(), true, &attempts, Vec::new(), T0);
        assert_eq!(uncapped.state, MasteryState::Proficient);
        let capped = compute_mastery_with_diagnostics(
            ConceptId::new(),
            true,
            &attempts,
            &[diagnostic.id],
            Vec::new(),
            T0,
        );
        assert_eq!(capped.state, MasteryState::Developing);
        // The diagnostic still counts as evidence for a later, uncapped attempt.
        let mut later = attempts.to_vec();
        later.push(b.seq(Correct, "practice"));
        let after = compute_mastery_with_diagnostics(
            ConceptId::new(),
            true,
            &later,
            &[diagnostic.id],
            Vec::new(),
            T0,
        );
        assert_eq!(after.state, MasteryState::Proficient);
        // A fall into REGRESSED still applies, and a diagnostic does not recover from it.
        let mut fall = later.clone();
        let d1 = b.seq(Incorrect, "diagnostic");
        let d2 = b.seq(Incorrect, "diagnostic");
        let d3 = b.seq(Correct, "diagnostic");
        let d4 = b.seq_with(Correct, "diagnostic-2", 0, true);
        let ids = [diagnostic.id, d1.id, d2.id, d3.id, d4.id];
        fall.extend([d1, d2]);
        let regressed =
            compute_mastery_with_diagnostics(ConceptId::new(), true, &fall, &ids, Vec::new(), T0);
        assert_eq!(regressed.state, MasteryState::Regressed);
        fall.extend([d3, d4]);
        let still =
            compute_mastery_with_diagnostics(ConceptId::new(), true, &fall, &ids, Vec::new(), T0);
        assert_eq!(still.state, MasteryState::Regressed);
    }

    /// Mirrors the TS `run(state, attempts)`: one transition from a stored state.
    fn run(from: MasteryState, attempts: &[EvidenceAttempt], taught: bool) -> MasteryState {
        step(from, taught, &counted_refs(attempts))
    }

    fn state_of(attempts: &[EvidenceAttempt], taught: bool) -> MasteryState {
        compute_mastery(ConceptId::new(), taught, attempts, vec![], T0).state
    }

    #[test]
    fn no_evidence_stays_unknown_and_taught_introduces() {
        assert_eq!(
            run(MasteryState::Unknown, &[], false),
            MasteryState::Unknown
        );
        assert_eq!(
            run(MasteryState::Unknown, &[], true),
            MasteryState::Introduced
        );
        assert_eq!(state_of(&[], false), MasteryState::Unknown);
        assert_eq!(state_of(&[], true), MasteryState::Introduced);
    }

    #[test]
    fn incorrect_attempt_introduces_and_insufficient_is_ignored() {
        let mut b = B::new();
        assert_eq!(
            run(MasteryState::Unknown, &[b.seq(Incorrect, "g1")], false),
            MasteryState::Introduced
        );
        assert_eq!(
            run(
                MasteryState::Unknown,
                &[b.seq(InsufficientEvidence, "g1")],
                false
            ),
            MasteryState::Unknown
        );
        assert_eq!(
            run(
                MasteryState::Unknown,
                &[b.seq(PartiallyCorrect, "g1")],
                false
            ),
            MasteryState::Introduced
        );
    }

    #[test]
    fn first_correct_with_hint_four_is_developing() {
        let mut b = B::new();
        let a = b.seq_with(Correct, "g1", 4, false);
        assert_eq!(
            run(MasteryState::Introduced, &[a], false),
            MasteryState::Developing
        );
    }

    #[test]
    fn proficient_needs_two_independent_groups_plus_transfer() {
        let mut b = B::new();
        let v = [b.seq(Correct, "g1"), b.seq_with(Correct, "g2", 0, true)];
        assert_eq!(
            run(MasteryState::Developing, &v, false),
            MasteryState::Proficient
        );
        // No transfer.
        let v = [b.seq(Correct, "g1"), b.seq(Correct, "g2")];
        assert_eq!(
            run(MasteryState::Developing, &v, false),
            MasteryState::Developing
        );
        // Same group.
        let v = [b.seq(Correct, "g1"), b.seq_with(Correct, "g1", 0, true)];
        assert_eq!(
            run(MasteryState::Developing, &v, false),
            MasteryState::Developing
        );
        // Hints above 1 on the transfer.
        let v = [b.seq(Correct, "g1"), b.seq_with(Correct, "g2", 2, true)];
        assert_eq!(
            run(MasteryState::Developing, &v, false),
            MasteryState::Developing
        );
    }

    #[test]
    fn latest_incorrect_blocks_proficient_but_partial_does_not() {
        let mut b = B::new();
        let v = [
            b.seq(Correct, "g1"),
            b.seq_with(Correct, "g2", 0, true),
            b.seq(Incorrect, "g3"),
        ];
        assert_eq!(
            run(MasteryState::Developing, &v, false),
            MasteryState::Developing
        );
        let v = [
            b.seq(Correct, "g1"),
            b.seq_with(Correct, "g2", 0, true),
            b.seq(PartiallyCorrect, "g3"),
        ];
        assert_eq!(
            run(MasteryState::Developing, &v, false),
            MasteryState::Proficient
        );
    }

    #[test]
    fn partial_does_not_break_an_incorrect_streak() {
        let mut b = B::new();
        let v = [
            b.seq(Incorrect, "a"),
            b.seq(PartiallyCorrect, "a"),
            b.seq(Incorrect, "a"),
        ];
        assert_eq!(
            run(MasteryState::Proficient, &v, false),
            MasteryState::Regressed
        );
    }

    #[test]
    fn full_solution_hint_never_counts_as_correct() {
        let mut b = B::new();
        let a = b.seq_with(Correct, "g1", 5, false);
        assert_eq!(
            run(MasteryState::Introduced, &[a], false),
            MasteryState::Introduced
        );
    }

    #[test]
    fn level_five_lockout() {
        let mut b = B::new();
        let mut v = vec![b.seq(Correct, "g1"), b.seq_with(Correct, "g2", 0, true)];
        v.push(b.seq_with(Incorrect, "g3", 5, false));
        assert_eq!(
            run(MasteryState::Introduced, &v, false),
            MasteryState::Introduced
        );
        // An independent correct after the lock restores earlier evidence.
        v.push(b.seq(Correct, "g4"));
        assert_eq!(
            run(MasteryState::Introduced, &v, false),
            MasteryState::Proficient
        );

        // A hinted correct after the lock does not unlock.
        let mut v = vec![b.seq(Correct, "g1"), b.seq_with(Correct, "g2", 0, true)];
        v.push(b.seq_with(Correct, "g3", 5, false));
        v.push(b.seq_with(Correct, "g4", 3, false));
        assert_eq!(
            run(MasteryState::Introduced, &v, false),
            MasteryState::Introduced
        );

        // State does not decrease when evidence is hidden.
        let mut v = vec![b.seq(Correct, "g1"), b.seq_with(Correct, "g2", 0, true)];
        v.push(b.seq_with(Correct, "g3", 5, false));
        assert_eq!(
            run(MasteryState::Developing, &v, false),
            MasteryState::Developing
        );
    }

    #[test]
    fn regression_rules() {
        let mut b = B::new();
        let v = [
            b.seq(Correct, "g"),
            b.seq(Incorrect, "g"),
            b.seq(Incorrect, "g"),
        ];
        assert_eq!(
            run(MasteryState::Proficient, &v, false),
            MasteryState::Regressed
        );
        assert_eq!(
            run(MasteryState::Proficient, &[b.seq(Incorrect, "g")], false),
            MasteryState::Proficient
        );
        let v = [
            b.seq(Incorrect, "g"),
            b.seq(Correct, "g"),
            b.seq(Incorrect, "g"),
        ];
        assert_eq!(
            run(MasteryState::Proficient, &v, false),
            MasteryState::Proficient
        );
        assert_eq!(
            run(MasteryState::Mastered, &[b.seq(Correct, "g")], false),
            MasteryState::Mastered
        );
        let v = [b.seq(Incorrect, "g"), b.seq(Incorrect, "g")];
        assert_eq!(
            run(MasteryState::Mastered, &v, false),
            MasteryState::Regressed
        );
    }

    #[test]
    fn regressed_stays_regressed_until_fresh_evidence() {
        let mut b = B::new();
        let hist = vec![b.seq(Incorrect, "g"), b.seq(Incorrect, "g")];
        assert_eq!(
            run(MasteryState::Regressed, &hist, false),
            MasteryState::Regressed
        );
        let mut v = hist.clone();
        v.push(b.seq(Correct, "g9"));
        assert_eq!(
            run(MasteryState::Regressed, &v, false),
            MasteryState::Regressed
        );

        // Old pre-regression evidence does not recover.
        let mut v = vec![b.seq(Correct, "g1"), b.seq_with(Correct, "g2", 0, true)];
        v.push(b.seq(Incorrect, "x"));
        v.push(b.seq(Incorrect, "x"));
        assert_eq!(
            run(MasteryState::Regressed, &v, false),
            MasteryState::Regressed
        );
        // Recovery needs two fresh independent answers including a transfer.
        v.push(b.seq(Correct, "g3"));
        v.push(b.seq_with(Correct, "g4", 0, true));
        assert_eq!(
            run(MasteryState::Regressed, &v, false),
            MasteryState::Proficient
        );
    }

    fn proficient(b: &mut B) -> Vec<EvidenceAttempt> {
        vec![
            b.day(0.0, Correct, "g1", 0, false),
            b.day(0.1, Correct, "g2", 0, true),
        ]
    }

    #[test]
    fn delayed_independent_correct_earns_mastered() {
        let mut b = B::new();
        let mut v = proficient(&mut b);
        assert_eq!(state_of(&v, true), MasteryState::Proficient);
        v.push(b.day(7.1, Correct, "g3", 0, false));
        assert_eq!(
            run(MasteryState::Proficient, &v, false),
            MasteryState::Mastered
        );
        assert_eq!(state_of(&v, true), MasteryState::Mastered);
    }

    #[test]
    fn same_day_repeats_never_earn_mastered() {
        let mut b = B::new();
        let mut v = proficient(&mut b);
        v.push(b.day(0.2, Correct, "g3", 0, false));
        v.push(b.day(0.3, Correct, "g4", 0, false));
        assert_eq!(
            run(MasteryState::Proficient, &v, false),
            MasteryState::Proficient
        );
    }

    #[test]
    fn early_hinted_or_partial_review_does_not_master() {
        let mut b = B::new();
        let mut v = proficient(&mut b);
        v.push(b.day(3.0, Correct, "g3", 0, false));
        assert_eq!(
            run(MasteryState::Proficient, &v, false),
            MasteryState::Proficient
        );
        let mut v = proficient(&mut b);
        v.push(b.day(8.0, Correct, "g3", 2, false));
        assert_eq!(
            run(MasteryState::Proficient, &v, false),
            MasteryState::Proficient
        );
        let mut v = proficient(&mut b);
        v.push(b.day(8.0, PartiallyCorrect, "g3", 0, false));
        assert_eq!(
            run(MasteryState::Proficient, &v, false),
            MasteryState::Proficient
        );
    }

    #[test]
    fn one_failed_review_keeps_state_two_regress() {
        let mut b = B::new();
        let mut v = proficient(&mut b);
        v.push(b.day(8.0, Incorrect, "g3", 0, false));
        assert_eq!(
            run(MasteryState::Proficient, &v, false),
            MasteryState::Proficient
        );
        v.push(b.day(8.1, Incorrect, "g4", 0, false));
        assert_eq!(
            run(MasteryState::Proficient, &v, false),
            MasteryState::Regressed
        );
        assert_eq!(state_of(&v, true), MasteryState::Regressed);
    }

    #[test]
    fn mastered_requires_latest_decisive_not_incorrect() {
        let mut b = B::new();
        let mut v = proficient(&mut b);
        v.push(b.day(8.0, Correct, "g3", 0, false));
        v.push(b.day(9.0, Incorrect, "g4", 0, false));
        assert_eq!(
            run(MasteryState::Proficient, &v, false),
            MasteryState::Proficient
        );
    }

    #[test]
    fn review_gap_widens_after_each_pass() {
        let mut b = B::new();
        let base = proficient(&mut b);
        assert_eq!(
            next_review_at(MasteryState::Proficient, &base),
            Some(t(0.1 + 7.0))
        );
        let mut one = base.clone();
        one.push(b.day(8.0, Correct, "g3", 0, false));
        assert_eq!(
            next_review_at(MasteryState::Mastered, &one),
            Some(t(8.0 + 21.0))
        );
        let mut two = one.clone();
        two.push(b.day(30.0, Correct, "g4", 0, false));
        assert_eq!(
            next_review_at(MasteryState::Mastered, &two),
            Some(t(30.0 + 60.0))
        );
        assert_eq!(next_review_at(MasteryState::Developing, &base), None);
    }

    #[test]
    fn missed_review_returns_next_day_and_restarts_ladder() {
        let mut b = B::new();
        let mut v = proficient(&mut b);
        v.push(b.day(8.0, Correct, "g3", 0, false));
        v.push(b.day(30.0, Incorrect, "g4", 0, false));
        assert_eq!(next_review_at(MasteryState::Mastered, &v), Some(t(31.0)));
        v.push(b.day(31.0, Correct, "g5", 0, false));
        assert_eq!(next_review_at(MasteryState::Mastered, &v), Some(t(38.0)));
    }

    #[test]
    fn pass_the_day_after_a_miss_does_not_master_but_a_week_later_does() {
        let mut b = B::new();
        let mut v = proficient(&mut b);
        v.push(b.day(7.5, Incorrect, "g3", 0, false));
        v.push(b.day(8.5, Correct, "g4", 0, false));
        assert_eq!(
            run(MasteryState::Proficient, &v, false),
            MasteryState::Proficient
        );
        v.push(b.day(15.6, Correct, "g5", 0, false));
        assert_eq!(
            run(MasteryState::Proficient, &v, false),
            MasteryState::Mastered
        );
    }

    #[test]
    fn early_miss_does_not_move_schedule() {
        let mut b = B::new();
        let mut v = proficient(&mut b);
        v.push(b.day(3.0, Incorrect, "g3", 0, false));
        assert_eq!(next_review_at(MasteryState::Proficient, &v), Some(t(7.1)));
    }

    #[test]
    fn schedule_restarts_after_regression_recovery() {
        let mut b = B::new();
        let mut all = proficient(&mut b);
        all.push(b.day(8.0, Correct, "g3", 0, false));
        all.push(b.day(40.0, Incorrect, "g4", 0, false));
        all.push(b.day(40.1, Incorrect, "g5", 0, false));
        all.push(b.day(41.0, Correct, "g6", 0, false));
        all.push(b.day(41.1, Correct, "g7", 0, true));
        assert_eq!(
            run(MasteryState::Regressed, &all, false),
            MasteryState::Proficient
        );
        assert_eq!(
            next_review_at(MasteryState::Proficient, &all),
            Some(t(41.1 + 7.0))
        );
        assert_eq!(
            run(MasteryState::Proficient, &all, false),
            MasteryState::Proficient
        );
        // End to end through the fold: mastered, regressed, recovered.
        assert_eq!(state_of(&all, true), MasteryState::Proficient);
    }

    #[test]
    fn fold_keeps_mastered_after_one_later_miss() {
        let mut b = B::new();
        let mut v = proficient(&mut b);
        v.push(b.day(8.0, Correct, "g3", 0, false));
        v.push(b.day(9.0, Incorrect, "g4", 0, false));
        assert_eq!(state_of(&v, true), MasteryState::Mastered);
    }

    #[test]
    fn insufficient_evidence_never_moves_mastery() {
        let mut b = B::new();
        let mut v = proficient(&mut b);
        let before = state_of(&v, true);
        v.push(b.day(9.0, InsufficientEvidence, "g3", 0, false));
        v.push(b.day(9.1, InsufficientEvidence, "g4", 0, false));
        assert_eq!(state_of(&v, true), before);
        assert_eq!(before, MasteryState::Proficient);
    }

    #[test]
    fn concept_state_reports_review_due_and_open_misconceptions() {
        let mut b = B::new();
        let v = proficient(&mut b);
        let s = compute_mastery(
            ConceptId::new(),
            true,
            &v,
            vec!["off by one".into()],
            t(30.0),
        );
        assert_eq!(s.state, MasteryState::Proficient);
        assert_eq!(s.open_misconceptions, vec!["off by one".to_string()]);
        assert!(s.evidence.contains("review is due"), "{}", s.evidence);
        let s = compute_mastery(ConceptId::new(), true, &v, vec![], t(1.0));
        assert!(s.evidence.contains("Next review in"), "{}", s.evidence);
    }
}

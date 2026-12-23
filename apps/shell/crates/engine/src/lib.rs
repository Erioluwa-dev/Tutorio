//! Deterministic learning rules for Tutorio Shell: mastery, grading and the next action.
//!
//! Everything here is a pure function over recorded evidence (D-5, D-38): the agent produces
//! verdicts, this crate turns them into grades, mastery and the next step. It is a port of
//! `packages/core` (`mastery.ts`, `next-action.ts`, `rubric.ts`, `evidence.ts`) adapted to the
//! `contracts` types.

mod evidence;
mod mastery;
mod next_action;
mod rubric;

pub use evidence::{EvidenceSummary, evidence_sentence, summarize_evidence};
pub use mastery::{
    EvidenceAttempt, RELEARN_DAYS, REVIEW_INTERVAL_DAYS, ReviewSchedule, compute_mastery,
    compute_mastery_with_diagnostics, next_review_at, review_schedule,
};
pub use next_action::{
    ConceptInput, EXAM_PASS_FRACTION, exam_passed, next_action, topological_order,
};
pub use rubric::{MIN_CONFIDENCE, grade_code, grade_from_rubric, rubric_problems};

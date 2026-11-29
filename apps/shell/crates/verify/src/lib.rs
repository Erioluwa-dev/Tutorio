//! Verification of generated content for Tutorio Shell (D-8, D-38).
//!
//! Nothing an agent writes reaches the learner until it passes here: outline and task structure
//! checks, then (for code) the reference passes the hidden tests, the starter fails them, and an
//! independent solver passes them. Tests run only through a fixed per-language allowlist.

mod outline;
mod paths;
mod runner;
mod solve;
mod structure;
mod verification;

pub use outline::{MAX_CONCEPTS, MIN_CONCEPTS, check_outline};
pub use paths::{MAX_PATH_LEN, check_relative_path, merge_files};
pub use runner::{
    RunError, RunLimits, RunOutcome, Sandbox, parse_counts, run_tests, toolchain_available,
    toolchain_program, truncate_output,
};
pub use solve::{code_solver_prompt, parse_review, parse_solution_files, rubric_review_prompt};
pub use structure::{
    MAX_FILE_BYTES, MAX_FILES, MAX_HINTS, MAX_TOTAL_BYTES, check_structure, structure_problems,
};
pub use verification::{
    VerifyOptions, structure_ok, verify_code_task, verify_task, verify_written_task,
};

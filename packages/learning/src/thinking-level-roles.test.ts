import { describe, expect, test } from "bun:test";
import { LEVEL_ROLES, ROLE_LIMITS, effectiveLevel } from "@tutorio/ai";
import { ROLES } from "./agents";
import { ASSIGNMENT_FEEDBACK_ROLE, ASSIGNMENT_HINT_ROLE, ASSIGNMENT_SOLUTION_ROLE } from "./assignments/agents";
import { DROP_ANALYSE_ROLE } from "./drops/analyse";
import { KEY_ROLES } from "./keys/agents";
import { MAP_ROLE, TRANSCRIBE_ROLE } from "./materials/service";
import { MODULE_PLANNER_ROLE } from "./modules/agents";
import { NOTES_PLANNER_ROLE, NOTES_WRITER_ROLE } from "./notes/pipeline";
import { NOTES_ROLE, SHEET_ROLE } from "./notes/quota";
import { NOTES_EDITOR_ROLE } from "./tier-routing";
import { PAPER_EXTRACT_ROLE, PAST_EXPLAIN_ROLE } from "./past-papers/agents";
import { TIMETABLE_EXTRACT_ROLE } from "./semester/handler";
import { FLASHCARD_ROLE } from "./flashcards";
import { STUDY_PACK_QUIZ_ROLE } from "./study-pack";
import { JUDGE_ROLE } from "./tutor-eval/runner";
import { TEACHING_JUDGE_ROLE } from "./teaching-eval/runner";
import { WORKING_PHOTO_ROLE } from "./working-photo/service";

/** Every role string the learning package sends to the gateway. "module.linker" and "audit.verifier" are local literals. */
const ALL_ROLES: readonly string[] = [
  ...Object.values(ROLES),
  ...Object.values(KEY_ROLES),
  ASSIGNMENT_FEEDBACK_ROLE, ASSIGNMENT_HINT_ROLE, ASSIGNMENT_SOLUTION_ROLE,
  MAP_ROLE, TRANSCRIBE_ROLE, MODULE_PLANNER_ROLE, NOTES_ROLE, SHEET_ROLE, NOTES_PLANNER_ROLE, NOTES_WRITER_ROLE, NOTES_EDITOR_ROLE,
  PAPER_EXTRACT_ROLE, PAST_EXPLAIN_ROLE, TIMETABLE_EXTRACT_ROLE, FLASHCARD_ROLE, STUDY_PACK_QUIZ_ROLE, DROP_ANALYSE_ROLE, JUDGE_ROLE, TEACHING_JUDGE_ROLE, WORKING_PHOTO_ROLE,
  "module.linker", "audit.verifier",
];

/** Roles that grade, check, solve or read a student's or a teacher's marking. They must never follow the level. */
const CHECKING_ROLES: readonly string[] = [
  ROLES.evaluator, ROLES.errorAnalyzer, ROLES.entailment, ROLES.solver,
  ...Object.values(KEY_ROLES), // includes markscheme.extract
  WORKING_PHOTO_ROLE, TEACHING_JUDGE_ROLE, JUDGE_ROLE, "audit.verifier",
];

describe("thinking level and the roles the learning package uses", () => {
  test("the list covers every role in the gateway's limits table", () => {
    for (const role of Object.keys(ROLE_LIMITS)) expect(ALL_ROLES).toContain(role);
  });

  test("grading and checking roles ignore the level on every tier", () => {
    for (const role of CHECKING_ROLES) {
      expect(LEVEL_ROLES.has(role)).toBe(false);
      for (const level of ["low", "auto", "high"] as const) {
        for (const tier of ["fast", "standard", "reasoning", "verifier"] as const) expect(effectiveLevel(tier, role, level)).toBe("auto");
      }
    }
  });

  test("the verifier tier ignores the level for every role", () => {
    for (const role of ALL_ROLES) expect(effectiveLevel("verifier", role, "high")).toBe("auto");
  });

  test("only course, notes, lesson, question-writing and tutor roles follow the level", () => {
    const following = [...new Set(ALL_ROLES)].filter((r) => effectiveLevel("standard", r, "high") === "high").sort();
    expect(following).toEqual(
      [ROLES.planner, MODULE_PLANNER_ROLE, "module.linker", ROLES.notes, SHEET_ROLE, NOTES_PLANNER_ROLE, NOTES_WRITER_ROLE, NOTES_EDITOR_ROLE, ROLES.teach, ROLES.teachWorked, ROLES.reteach, ROLES.hint,
        ROLES.examiner, ROLES.templateAuthor, ROLES.factExaminer, ROLES.tutor].sort(),
    );
  });
});

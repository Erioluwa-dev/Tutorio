import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type {
  DiagnosticQuestionView,
  FeedbackView,
  MasterySummaryView,
  PracticeQuestionView,
  PrerequisiteCheckView,
  ReteachView,
  QuestionView,
  ReviewSummaryView,
  SessionContext,
  TeachingView,
} from "@tutorio/learning";
import { DiagnosticQuestion } from "./diagnostic-question";
import { Feedback } from "./feedback";
import { MasterySummary } from "./mastery-summary";
import { Paused } from "./paused-completed";
import { PracticeQuestion } from "./practice-question";
import { PrerequisiteCheck } from "./prerequisite-check";
import { ReviewSummary } from "./review-summary";
import { Reteach, Teaching } from "./teaching";
import { AiNotice } from "../../../_components/ai-notice";

const context = (over: Partial<SessionContext> = {}): SessionContext => ({
  courseTitle: "Recursion",
  mode: "learning",
  stage: "Practice",
  learning: "Base case",
  why: "Trying first is how the idea sticks.",
  next: "Feedback right after you answer.",
  ...over,
});

const base = (over: Partial<SessionContext> = {}) => ({
  sessionId: "s1",
  courseId: "c1",
  conceptId: "k1",
  conceptName: "Base case",
  context: context(over),
  progress: { diagnostic: null, review: null, masteryState: "DEVELOPING" as const, concept: { position: 3, total: 6 } },
  allowedActions: ["submit_answer" as const, "request_hint" as const, "pause" as const],
  budgetExceeded: false,
});

const question = (over: Partial<QuestionView> = {}): QuestionView => ({
  id: "q1",
  prompt: "What does fact(0) return?",
  answerType: "exact_value",
  options: null,
  hintLevelUsed: 0,
  hints: [],
  maxHintLevel: 5,
  acceptsWorking: false,
  check: { status: "verified", checks: ["The answer was recomputed, or the program run in the sandbox"] },
  ...over,
});

const practice = (q: QuestionView, over: Partial<PracticeQuestionView> = {}): PracticeQuestionView => ({
  kind: "practice_question",
  ...base(),
  phase: "practice",
  question: q,
  ungradedNotice: null,
  ...over,
});

describe("session shell", () => {
  test("every learning screen shows stage, what, why and next, plus a way back to the course", () => {
    const html = renderToStaticMarkup(<PracticeQuestion view={practice(question())} />);
    expect(html).toContain('class="session-top"');
    expect(html).toContain('class="stage-pill">Practice<');
    expect(html).toContain("Why this step");
    for (const label of ["Learning", "Why", "Next"]) expect(html).toContain(`<dt>${label}</dt>`);
    expect(html).toContain("Trying first is how the idea sticks.");
    expect(html).toContain("Feedback right after you answer.");
    expect(html).toContain('href="/courses/c1"');
    expect(html).toContain("Concept 3 of 6");
    expect(html).toContain("Developing");
  });

  test("the diagnostic shows its position and calls itself a check, not a test", () => {
    const view: DiagnosticQuestionView = {
      kind: "diagnostic_question",
      ...base({ stage: "Checking where to start" }),
      progress: { diagnostic: { current: 2, total: 5 }, review: null, masteryState: "UNKNOWN", concept: { position: 1, total: 6 } },
      question: question(),
    };
    const html = renderToStaticMarkup(<DiagnosticQuestion view={view} />);
    expect(html).toContain("Checking where to start");
    expect(html).toContain("Question 2 of 5");
    expect(html).toContain('role="progressbar"');
    expect(html).toContain('aria-valuenow="2"');
    expect(html).toContain("This is a check, not a test");
    expect(html).toContain("I don&#x27;t know");
    expect(html).not.toContain("Hints");
  });

  test("the prerequisite check is labelled as a quick check on foundations", () => {
    const view: PrerequisiteCheckView = {
      kind: "prerequisite_check",
      ...base({ stage: "Quick check on foundations" }),
      prerequisite: { conceptId: "k0", name: "Function calls", masteryState: "INTRODUCED" },
      reason: "Two misses in a row.",
    };
    const html = renderToStaticMarkup(<PrerequisiteCheck view={view} />);
    expect(html).toContain("Quick check on foundations");
    expect(html).toContain("Function calls");
  });

  test("a review shows its own position", () => {
    const view = practice(question({ maxHintLevel: 1 }), {
      phase: "review",
      ...base({ mode: "review", stage: "Review 2 of 3", learning: "Remembering Base case" }),
      progress: { diagnostic: null, review: { current: 2, total: 3 }, masteryState: "PROFICIENT", concept: { position: 3, total: 6 } },
    });
    const html = renderToStaticMarkup(<PracticeQuestion view={view} />);
    expect(html).toContain("Review 2 of 3");
    expect(html).toContain("Review question");
    expect(html).toContain("Remembering Base case");
  });

  test("leaving controls live in the overflow menu, and the primary action sits in the action bar", () => {
    const html = renderToStaticMarkup(<Feedback view={feedback()} />);
    expect(html).toContain('aria-label="Session options"');
    expect(html).toContain("Pause and come back later");
    expect(html).toMatch(/class="actions action-bar"[\s\S]*See another explanation/);
  });

  test("hints sit in the rail with the cost of every rung stated before it is used", () => {
    const html = renderToStaticMarkup(<PracticeQuestion view={practice(question())} />);
    expect(html).toMatch(/class="session-rail[^"]*"[\s\S]*Hints<\/h2>/);
    expect(html).toContain("Your answer still counts as your own");
    expect(html).toContain("Pauses your level until a hint-free correct answer");
  });

  test("the starting check never offers a working field", () => {
    const view: DiagnosticQuestionView = {
      kind: "diagnostic_question",
      ...base({ stage: "Checking where to start" }),
      progress: { diagnostic: { current: 1, total: 3 }, review: null, masteryState: "UNKNOWN", concept: { position: 1, total: 6 } },
      question: question({ acceptsWorking: true }),
    };
    expect(renderToStaticMarkup(<DiagnosticQuestion view={view} />)).not.toContain("working");
  });

  test("a paused session says the place is saved and offers a way back", () => {
    const html = renderToStaticMarkup(<Paused view={{ kind: "paused", ...base({ stage: "Paused" }), allowedActions: ["resume"] }} />);
    expect(html).toContain("Your place is saved");
    expect(html).toContain("Resume where I stopped");
    expect(html).toContain('href="/dashboard"');
  });
});

describe("practice by answer type", () => {
  test("multiple choice is a radio group with a legend", () => {
    const q = question({ answerType: "multiple_choice", options: [{ id: "a", text: "Option A" }, { id: "b", text: "Option B" }] });
    const html = renderToStaticMarkup(<PracticeQuestion view={practice(q)} />);
    expect(html).toContain("<legend>Choose one answer</legend>");
    expect(html.match(/<input[^>]*type="radio"[^>]*name="response"/g)).toHaveLength(2);
    expect(html).toContain("Pick the one answer you think is best.");
  });

  test("exact value is a labelled one-line input; free text a labelled textarea; code a code editor", () => {
    const exact = renderToStaticMarkup(<PracticeQuestion view={practice(question())} />);
    expect(exact).toContain('<label for="response">Your answer</label>');
    expect(exact).toMatch(/<input id="response"[^>]*type="text"[^>]*name="response"/);
    expect(exact).toContain("Type just the value");
    const free = renderToStaticMarkup(<PracticeQuestion view={practice(question({ answerType: "free_text" }))} />);
    expect(free).toMatch(/<textarea id="response"[^>]*name="response"/);
    expect(free).toContain("Explaining why counts");
    const code = renderToStaticMarkup(<PracticeQuestion view={practice(question({ answerType: "code" }))} />);
    expect(code).toContain("Write a Python program");
    expect(code).toContain("<textarea");
  });

  test("SQL exact-value results use a multiline, case-sensitive TSV entry box", () => {
    const html = renderToStaticMarkup(<PracticeQuestion view={practice(question({ sqlOutput: true }))} />);
    expect(html).toMatch(/<textarea id="response"[^>]*name="response"/);
    expect(html).toContain("tab-separated text, including its header and rows");
    expect(html).not.toContain('type="text"');
  });

  test("confidence is asked and a skip is offered, but no show-solution shortcut exists", () => {
    const html = renderToStaticMarkup(<PracticeQuestion view={practice(question())} />);
    expect(html).toContain("How sure are you?");
    for (const label of ["Guessing", "Fairly sure", "Certain"]) expect(html).toContain(label);
    expect(html).toContain("I don&#x27;t know");
    expect(html).not.toMatch(/show (me )?the (answer|solution)/i);
    expect(html).not.toContain("Show hint 5");
  });
});

describe("progressive hints", () => {
  test("hints start at the nudge, name what each level gives, and show how many are used", () => {
    const none = renderToStaticMarkup(<PracticeQuestion view={practice(question())} />);
    expect(none).toContain("Show hint 1: A nudge about where to look");
    expect(none).toContain("0 of 5 used");
    const used = renderToStaticMarkup(
      <PracticeQuestion view={practice(question({ hintLevelUsed: 2, hints: [{ level: 1, text: "Look at the input." }, { level: 2, text: "Apply the base case." }] }))} />,
    );
    expect(used).toContain("Hint 2 of 5: The idea to apply");
    expect(used).toContain("Show hint 3: A similar worked example");
    expect(used).toContain("2 of 5 used");
  });

  test("a review offers a single nudge and says why", () => {
    const html = renderToStaticMarkup(<PracticeQuestion view={practice(question({ maxHintLevel: 1 }), { phase: "review" })} />);
    expect(html).toContain("A review allows one nudge");
    expect(html).toContain("0 of 1 used");
    const spent = renderToStaticMarkup(
      <PracticeQuestion view={practice(question({ maxHintLevel: 1, hintLevelUsed: 1, hints: [{ level: 1, text: "Hint" }] }), { phase: "review", allowedActions: ["submit_answer", "pause"] })} />,
    );
    expect(spent).not.toContain("Hints</h2>");
  });
});

describe("faded worked example", () => {
  const teaching = (worked: TeachingView["worked"]): TeachingView => ({
    kind: "teaching",
    ...base({ stage: "Learning" }),
    allowedActions: ["continue", "pause"],
    explanation: "A base case answers directly.",
    fallback: false,
    pending: false,
    worked,
  });

  test("shows the full example, then a similar problem with its last step held back behind a reveal", () => {
    const html = renderToStaticMarkup(
      <Teaching
        view={teaching({
          example: { problem: "What does f(2) return?", steps: ["f(2) is 2 + f(1).", "f(1) is 1, so f(2) is 3."] },
          completion: { problem: "What does f(3) return?", shownSteps: ["f(3) is 3 + f(2)."], finalStep: "So f(3) is 6." },
        })}
      />,
    );
    expect(html).toContain("A worked example");
    expect(html).toContain("f(1) is 1, so f(2) is 3.");
    expect(html).toContain("Finish this one");
    expect(html).toContain("Write the last step");
    expect(html).toContain("Show me the last step");
    expect(html).not.toContain("So f(3) is 6.");
    expect(html).toContain("Try a question");
  });

  test("ordinary teaching has no worked example", () => {
    expect(renderToStaticMarkup(<Teaching view={teaching(null)} />)).not.toContain("A worked example");
  });
});

describe("AI notice and report a mistake (E-014)", () => {
  const QUIET = "Tutorio is an AI tutor and can make mistakes. Check important answers.";
  const STRONG = "This grade was given by AI against a marking guide and may be wrong.";
  const teaching = (): TeachingView => ({
    kind: "teaching",
    ...base({ stage: "Learning" }),
    allowedActions: ["continue", "pause"],
    explanation: "A base case answers directly.",
    fallback: false,
    pending: false,
    worked: null,
  });
  const reteach = (): ReteachView => ({
    kind: "reteach",
    ...base({ stage: "Another way" }),
    allowedActions: ["continue", "pause"],
    explanation: "Think of a staircase with a last step.",
    fallback: false,
    pending: false,
  });

  test("teaching and re-teaching text carry the quiet notice and a report control", () => {
    for (const html of [renderToStaticMarkup(<Teaching view={teaching()} />), renderToStaticMarkup(<Reteach view={reteach()} />)]) {
      expect(html).toContain(QUIET);
      expect(html).toContain("Report a mistake");
      expect(html).toContain("What is the problem?");
      expect(html).toContain("do not change your");
    }
  });

  test("feedback from an exact check gets the quiet line; feedback marked by AI gets the stronger label instead", () => {
    const exact = renderToStaticMarkup(<Feedback view={feedback()} />);
    expect(exact).toContain(QUIET);
    expect(exact).not.toContain(STRONG);
    const graded = renderToStaticMarkup(<Feedback view={feedback({ gradedByAi: true })} />);
    expect(graded).toContain(STRONG);
    expect(graded).toContain('class="ai-notice grade"');
    expect(graded).toContain("Report a mistake");
  });

  test("the report form sits behind a quiet small button that opens a dialog, never a banner, and the reason is required", () => {
    const html = renderToStaticMarkup(<AiNotice report={{ kind: "notes", courseId: "c1", conceptId: "k1" }} />);
    expect(html).toContain('class="ai-notice"');
    expect(html).toContain('class="report-sheet-root no-print report-mistake"');
    expect(html).toMatch(/<button[^>]*class="btn btn-quiet btn-sm report-trigger"[^>]*aria-haspopup="dialog"[^>]*>Report a mistake<\/button>/);
    expect(html).toMatch(/<dialog class="report-sheet" aria-labelledby="[^"]+-title"/);
    for (const reason of ["Something here is wrong", "It is confusing or hard to follow", "Something else"]) expect(html).toContain(reason);
    expect(html).toContain("required");
    expect(html).toContain('maxLength="500"');
    expect(html).toContain("Which part? (optional)");
    // A tutor reply is sent as it is, so there is no "which part" box.
    expect(renderToStaticMarkup(<AiNotice report={{ kind: "tutor", sessionId: "s1", conceptId: "k1", reply: "Think about n = 0." }} />)).not.toContain("Which part?");
  });

  test("under a tutor reply the trigger says just Report, and screen readers hear what it reports", () => {
    const html = renderToStaticMarkup(<AiNotice reportLabel="Report" report={{ kind: "tutor", sessionId: "s1", conceptId: "k1", reply: "Think about n = 0." }} />);
    expect(html).toMatch(/report-trigger"[^>]*>Report<span class="sr-only"> a mistake in this reply<\/span><\/button>/);
  });

  test("a notice without a report target is just the line", () => {
    const html = renderToStaticMarkup(<AiNotice />);
    expect(html).toContain(QUIET);
    expect(html).not.toContain("Report a mistake");
  });
});

describe("question report", () => {
  test("every question screen offers a report with reasons, an optional note and a promise that grades are unaffected", () => {
    const html = renderToStaticMarkup(<PracticeQuestion view={practice(question())} />);
    expect(html).toContain("Report a problem with this question");
    for (const reason of ["The answer key looks wrong", "The question is confusing or ambiguous", "mistake in the wording"]) expect(html).toContain(reason);
    expect(html).toContain("Tell us more (optional)");
    expect(html).toContain('maxLength="500"');
    expect(html).toContain("do not change your grade or progress");
  });

  test("the question report trigger is a quiet small button, not a text link, and opens a labelled dialog", () => {
    const html = renderToStaticMarkup(<PracticeQuestion view={practice(question())} />);
    expect(html).not.toContain("<summary>Report");
    expect(html).toMatch(/<button[^>]*class="btn btn-quiet btn-sm report-trigger"[^>]*>Report a problem with this question<\/button>/);
    expect(html).toMatch(/<fieldset role="radiogroup" aria-labelledby="([^"]+)"><legend id="\1">What is wrong\?<\/legend>/);
    // The report has its own form, so it must sit outside the answer form.
    expect(html.indexOf("report-sheet-root")).toBeGreaterThan(html.indexOf("</form>"));
  });
});

describe("V-003 session layout", () => {
  test("the top bar has a labelled leave button, a progress bar for the concept and the step count", () => {
    const html = renderToStaticMarkup(<PracticeQuestion view={practice(question())} />);
    expect(html).toContain('<a class="icon-btn session-leave" aria-label="Leave the session and go back to Recursion. Your place is saved." href="/courses/c1">');
    expect(html).toContain('aria-label="Concepts in this course"');
    expect(html).toContain('aria-valuenow="3"');
    expect(html).toContain("Concept 3 of 6");
  });

  test("the session menu items are buttons", () => {
    const html = renderToStaticMarkup(<Feedback view={feedback()} />);
    expect(html).toContain('<summary class="icon-btn" aria-label="Session options">');
    expect(html).toMatch(/class="btn btn-secondary btn-sm btn-block"[^>]*>Pause and come back later/);
    expect(html).toMatch(/class="btn btn-secondary btn-sm btn-block" href="\/learn\/s1\/summary">Session summary/);
    expect(html).toMatch(/class="btn btn-quiet btn-sm btn-block" href="\/dashboard">Back to today/);
  });

  test("the action bar uses the primary button for the main action and secondary for the rest", () => {
    const html = renderToStaticMarkup(<PracticeQuestion view={practice(question())} />);
    expect(html).toMatch(/class="actions action-bar"><button type="submit" class="btn btn-primary"[^>]*>Submit answer/);
    expect(html).toMatch(/class="btn btn-secondary"[^>]*>I don&#x27;t know/);
    expect(html).toContain('class="btn btn-secondary hints-jump" href="#hints"');
    // The starting check has no hints, so no jump to them.
    const diag: DiagnosticQuestionView = {
      kind: "diagnostic_question",
      ...base({ stage: "Checking where to start" }),
      progress: { diagnostic: { current: 1, total: 3 }, review: null, masteryState: "UNKNOWN", concept: { position: 1, total: 6 } },
      question: question(),
    };
    expect(renderToStaticMarkup(<DiagnosticQuestion view={diag} />)).not.toContain("hints-jump");
  });

  test("the next hint rung is the button, with its cost on it", () => {
    const html = renderToStaticMarkup(<PracticeQuestion view={practice(question())} />);
    expect(html).toMatch(/<button type="button" class="btn btn-secondary btn-block rung-btn">[\s\S]*?Show hint 1: A nudge about where to look<\/span><span class="cost">Your answer still counts as your own<\/span><\/span><\/button>/);
  });

  test("a question shows only the chips it has data for: never an invented source, and the status it really has (P-002)", () => {
    const html = renderToStaticMarkup(<PracticeQuestion view={practice(question({ check: { status: "unkeyed", checks: [] } }))} />);
    expect(html).toContain('<li class="q-chip">Short answer</li>');
    expect(html).not.toMatch(/past question|key-status-verified/i);
    expect(html).toContain("No answer yet");
  });

  test("the feedback card is tinted by outcome and still says the outcome in words", () => {
    for (const [outcome, label] of [["correct", "Correct"], ["partially_correct", "Partly correct"], ["incorrect", "Not quite"]] as const) {
      const html = renderToStaticMarkup(<Feedback view={feedback({ outcome })} />);
      expect(html).toContain(`class="feedback-card outcome-${outcome}"`);
      expect(html).toContain(`</span> ${label}</span>`);
    }
  });

  test("no working list appears while the feedback view carries no working", () => {
    expect(renderToStaticMarkup(<Feedback view={feedback()} />)).not.toContain("working-steps");
  });

  test("the working list shows each line's verdict once the view carries working", () => {
    const html = renderToStaticMarkup(
      <Feedback
        view={feedback({
          working: [
            { line: 1, text: "x + 1 = 3", verdict: "valid" },
            { line: 2, text: "x = 4", verdict: "invalid", from: 1 },
          ],
        })}
      />,
    );
    expect(html).toContain("working-steps");
    expect(html).toContain("Does not follow");
  });
});

const feedback = (over: Partial<FeedbackView> = {}): FeedbackView => ({
  kind: "feedback",
  ...base({ stage: "Feedback" }),
  question: { id: "q1", prompt: "What does fact(0) return?", check: { status: "proposed", checks: ["An independent solve agreed with the answer"] } },
  yourAnswer: "0",
  hintLevelUsed: 0,
  outcome: "incorrect",
  whatWasRight: null,
  whatWasWrong: "fact(0) returns 1, not 0.",
  why: "The base case is the product of nothing.",
  nextCorrection: "Check what the empty product is.",
  misconception: null,
  nextStep: "reteach",
  strengthChange: { before: null, after: null },
  gradedByAi: false,
  working: null,
  allowedActions: ["continue", "pause"],
  ...over,
});

describe("inline feedback", () => {
  test("shows the verdict as text and symbol, the answer given, and the next action", () => {
    const html = renderToStaticMarkup(<Feedback view={feedback()} />);
    expect(html).toContain("Not quite");
    expect(html).toContain("✗");
    expect(html).toContain("Your answer:");
    expect(html).toContain("No hints used.");
    expect(html).toContain("What went wrong");
    expect(html).toContain("One small correction");
    expect(html).toContain("See another explanation");
  });

  test("names the hint level used and offers the right next step per outcome", () => {
    const html = renderToStaticMarkup(<Feedback view={feedback({ outcome: "correct", hintLevelUsed: 2, nextStep: "transfer", whatWasWrong: null })} />);
    expect(html).toContain("Correct");
    expect(html).toContain("Hints used: up to level 2 (The idea to apply).");
    expect(html).toContain("Try a new situation");
    expect(renderToStaticMarkup(<Feedback view={feedback({ nextStep: "review_summary" })} />)).toContain("See my review results");
  });

  test("shows what the answer did to strength, and nothing until there is a reading", () => {
    const up = renderToStaticMarkup(<Feedback view={feedback({ outcome: "correct", strengthChange: { before: 41, after: 58 } })} />);
    expect(up).toContain('class="strength-change up"');
    expect(up).toContain("41% → ");
    expect(up).toContain("(+17)");
    const first = renderToStaticMarkup(<Feedback view={feedback({ strengthChange: { before: null, after: 30 } })} />);
    expect(first).toContain("(first reading)");
    expect(renderToStaticMarkup(<Feedback view={feedback()} />)).not.toContain("strength-change");
  });

  test("lets the student report the question they just saw", () => {
    expect(renderToStaticMarkup(<Feedback view={feedback()} />)).toContain("Report a problem with this question");
  });
});

describe("mastery update", () => {
  const summary: MasterySummaryView = {
    kind: "mastery_summary",
    ...base({ stage: "Mastery update" }),
    masteryState: "PROFICIENT",
    event: {
      rule: "proficient.two_independent_with_transfer",
      fromState: "DEVELOPING",
      toState: "PROFICIENT",
      evidence: [{ attemptId: "a1", questionId: "q1", outcome: "correct", maxHintLevel: 0, variantGroup: "g", isTransfer: true, createdAt: "2026-01-01T00:00:00.000Z" }],
    },
    nextAction: { action: "advance", conceptId: "k2", conceptName: "Recursive case", reason: "Ready to move on." },
    bankExhausted: false,
    evidenceSummary: { counted: 3, independentCorrect: 2, helpedCorrect: 1, transferCorrect: 1, partial: 0, incorrect: 0, solutionViewed: false },
    evidenceSentence: "2 correct answers without hints, 1 correct answer with hints.",
    remaining: ["A correct answer without hints in a review, due 2026-01-08."],
    unlocks: "Recursive case builds on this and is ready to start.",
    activeMisconceptions: [{ id: "m1", description: "Thinks recursion stops on its own." }],
    strength: 72,
    calibrationAdvice: "When you feel certain here you are often wrong.",
    allowedActions: ["continue", "pause"],
  };

  test("shows the state, what moved, the evidence, what is missing, mix-ups and what it unlocks", () => {
    const html = renderToStaticMarkup(<MasterySummary view={summary} />);
    expect(html).toContain("Developing");
    expect(html).toContain("Proficient");
    expect(html).toContain("2 correct answers without hints, 1 correct answer with hints.");
    expect(html).toContain("a new situation");
    expect(html).toContain("Still to show");
    expect(html).toContain("in a review, due 2026-01-08");
    expect(html).toContain("Mix-ups to watch");
    expect(html).toContain("Recursive case builds on this and is ready to start.");
    expect(html).toContain("Recommended next step");
    expect(html).toContain('href="/courses/c1/concepts/k1"');
  });

  test("shows the ladder, a worded strength meter and confidence advice", () => {
    const html = renderToStaticMarkup(<MasterySummary view={summary} />);
    expect(html).toContain('aria-label="Mastery ladder"');
    expect(html).toContain("(you are here)");
    expect(html).toContain("Strong");
    expect(html).toContain('aria-valuenow="72"');
    expect(html).toContain("About your confidence:");
    expect(html).toContain('class="celebrate"');
  });

  test("never rewards activity: no points, XP or level-ups", () => {
    const html = renderToStaticMarkup(<MasterySummary view={summary} />);
    expect(html).not.toMatch(/points|\bxp\b|level up/i);
  });
});

describe("review results", () => {
  const view: ReviewSummaryView = {
    kind: "review_summary",
    ...base({ mode: "review", stage: "Review results" }),
    allowedActions: ["continue", "pause"],
    finished: false,
    results: [
      {
        conceptId: "k1",
        name: "Base case",
        outcome: "correct",
        stateBefore: "PROFICIENT",
        stateAfter: "MASTERED",
        result: { verdict: "mastered", headline: "Mastered", detail: "You answered without help a week or more after first showing proficiency." },
      },
      {
        conceptId: "k2",
        name: "Recursive case",
        outcome: "incorrect",
        stateBefore: "PROFICIENT",
        stateAfter: "PROFICIENT",
        result: { verdict: "missed", headline: "Not this time", detail: "One miss does not lower your level; two in a row would." },
      },
    ],
  };

  test("lists each concept with its result in words and a symbol, and offers to finish", () => {
    const html = renderToStaticMarkup(<ReviewSummary view={view} />);
    expect(html).toContain("Review results");
    expect(html).toContain("Mastered");
    expect(html).toContain("Not this time");
    expect(html).toContain("★");
    expect(html).toContain("Finish review");
  });

  test("once finished it points back to the dashboard instead", () => {
    const html = renderToStaticMarkup(<ReviewSummary view={{ ...view, finished: true, allowedActions: [] }} />);
    expect(html).toContain("Review finished");
    expect(html).toContain("Back to your dashboard");
    expect(html).not.toContain("Finish review");
  });
});

describe("How we checked this (P-002)", () => {
  test("a practice question shows its answer status and the checks it passed", () => {
    const html = renderToStaticMarkup(<PracticeQuestion view={practice(question())} />);
    expect(html).toContain("key-status-verified");
    expect(html).toContain("Verified");
    expect(html).toContain("How we checked this");
    expect(html).toContain("The answer was recomputed, or the program run in the sandbox");
    expect(html).toContain('aria-haspopup="dialog"');
  });

  test("feedback shows the status too, with the unverified caveat for a proposed key", () => {
    const html = renderToStaticMarkup(<Feedback view={feedback()} />);
    expect(html).toContain("key-status-proposed");
    expect(html).toContain("How we checked this");
    expect(html).toContain("An independent solve agreed with the answer");
  });

  test("a disputed question says so in words", () => {
    const html = renderToStaticMarkup(<PracticeQuestion view={practice(question({ check: { status: "disputed", checks: [] } }))} />);
    expect(html).toContain("Disputed");
  });
});

import { recursionCurriculum } from "@tutorio/content";
import type { Question } from "@tutorio/core";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { auditPage, axeScan, type AxeResult, type PageAudit } from "./audit";
import type { Browser } from "./playwright-types";

export interface StepRecord {
  n: number;
  name: string;
  url: string;
  screenshot: string | null;
  viewport: string;
  ok: boolean;
  error?: string;
  audit?: PageAudit;
  axe?: AxeResult;
  notes?: Record<string, unknown>;
}

export interface WalkthroughResult {
  steps: StepRecord[];
  consoleErrors: string[];
  email: string;
  /** Why the walk stopped early, if it did. */
  failure: string | null;
}

const DESKTOP = { width: 1100, height: 900 };
const MOBILE = { width: 390, height: 844 };
/** Screens that are long by nature are captured whole; the rest are the first screenful, which keeps the files small. */
const FULL_PAGE = new Set(["dashboard", "course-detail", "concept-mastery", "notes", "admin-queue", "session-summary", "mastery-update", "mobile-dashboard", "mobile-course", "mobile-concept"]);
const norm = (s: string): string => s.replace(/```[a-z]*/g, "").toLowerCase().replace(/[^a-z0-9]/g, "");

function findQuestion(uiText: string): Question {
  const ui = norm(uiText);
  const hit =
    recursionCurriculum.questions.find((q) => norm(q.prompt) === ui) ??
    recursionCurriculum.questions.find((q) => ui.startsWith(norm(q.prompt).slice(0, 50)) || norm(q.prompt).startsWith(ui.slice(0, 50)));
  if (hit === undefined) throw new Error(`could not match the question on screen: ${uiText.slice(0, 80)}`);
  return hit;
}

export async function walkthrough(browser: Browser, base: string, outDir: string, email: string): Promise<WalkthroughResult> {
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  const page = await browser.newPage({ viewport: DESKTOP, deviceScaleFactor: 1 });
  const steps: StepRecord[] = [];
  const consoleErrors: string[] = [];
  page.on("console", (m) => {
    // Resource 404s for favicons and the like are not application errors.
    if (m.type() === "error" && !/favicon|Failed to load resource/.test(m.text())) consoleErrors.push(m.text());
  });
  page.on("pageerror", (e) => consoleErrors.push(e.message));

  let failure: string | null = null;
  let viewport = "desktop";
  let n = 0;

  /** Runs one named step; a failure is recorded with a screenshot of where it stopped, then the walk ends. */
  async function step(name: string, shot: string | null, fn: () => Promise<unknown>, opts: { fullPage?: boolean } = {}): Promise<void> {
    n += 1;
    const rec: StepRecord = { n, name, url: "", screenshot: null, viewport, ok: false };
    steps.push(rec);
    try {
      const notes = await fn();
      if (typeof notes === "object" && notes !== null) rec.notes = notes as Record<string, unknown>;
      rec.url = new URL(page.url()).pathname;
      if (shot !== null) {
        await page.screenshot({ path: join(outDir, `${String(n).padStart(2, "0")}-${shot}.png`), fullPage: opts.fullPage ?? FULL_PAGE.has(shot) });
        rec.screenshot = `${String(n).padStart(2, "0")}-${shot}.png`;
      }
      rec.audit = await auditPage(page);
      rec.axe = await axeScan(page);
      rec.ok = true;
      if (rec.axe.blocking > 0) {
        // Recorded and reported at the end rather than stopping the walk, so one run lists every screen that needs fixing.
        rec.ok = false;
        rec.error = `axe: ${rec.axe.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => `${v.id} (${v.impact}, ${String(v.nodes)} nodes, e.g. ${v.targets.join(" | ")})`).join("; ")}`;
      }
    } catch (e) {
      rec.error = e instanceof Error ? e.message : String(e);
      rec.url = new URL(page.url()).pathname;
      await page.screenshot({ path: join(outDir, `${String(n).padStart(2, "0")}-FAILED.png`), fullPage: false }).catch(() => undefined);
      throw e;
    }
  }

  const stage = async (text: string): Promise<void> => {
    try {
      await page.waitForSelector(`.session-top .stage-pill:has-text("${text}")`, { timeout: 30_000 });
    } catch {
      const seen = await page.locator(".session-top .stage-pill").first().innerText().catch(() => "(no context bar)");
      throw new Error(`expected the "${text}" screen but saw "${seen}" at ${new URL(page.url()).pathname}`);
    }
  };
  const click = async (name: string | RegExp, exact = false): Promise<void> => {
    await page.getByRole("button", { name, exact }).first().click();
  };
  const questionText = async (): Promise<string> => page.locator(".question-box").first().innerText();

  /** Answers the question on screen. `how` picks a right answer, a wrong one, or "I don't know". */
  async function answer(how: "right" | "wrong" | "dontknow", confidence: "Guessing" | "Fairly sure" | "Certain" = "Certain"): Promise<Question> {
    const q = findQuestion(await questionText());
    if (how === "dontknow") {
      await page.getByRole("button", { name: /I don.t know/ }).click();
      return q;
    }
    if (q.answer_type === "multiple_choice") {
      const options = q.options ?? [];
      const pick = how === "right" ? options.find((o) => o.id === q.expected_answer) : options.find((o) => o.id !== q.expected_answer);
      if (pick === undefined) throw new Error(`no ${how} option for ${q.id}`);
      await page.getByLabel(pick.text, { exact: true }).first().check();
    } else {
      await page.locator("#response").fill(how === "right" ? (q.expected_answer ?? "") : "999");
    }
    await page.getByLabel(confidence, { exact: true }).first().check();
    await click("Submit answer", true);
    return q;
  }

  /** Presses Tab (or Shift+Tab) until the focused element matches; returns whether it shows a visible focus indicator. */
  async function focusVia(selector: string, text: string | null = null, backwards = false): Promise<boolean> {
    for (let i = 0; i < 80; i++) {
      await page.keyboard.press(backwards ? "Shift+Tab" : "Tab");
      const hit = await page.evaluate(
        (a: { selector: string; text: string | null }) => {
          const el = document.activeElement;
          if (el === null || !el.matches(a.selector) || (a.text !== null && !el.textContent.includes(a.text))) return null;
          const cs = getComputedStyle(el);
          return (cs.outlineStyle !== "none" && parseFloat(cs.outlineWidth) > 0) || cs.boxShadow !== "none";
        },
        { selector, text },
      );
      if (hit !== null) return hit;
    }
    throw new Error(`keyboard focus never reached ${selector}${text === null ? "" : ` "${text}"`}`);
  }

  const age = async (days: number): Promise<number> => (await page.request.post(`${base}/api/e2e/age`, { data: { days } })).status();

  try {
    // ---- 1. sign up, first-run dashboard
    await step("Sign up", "sign-up", async () => {
      await page.goto(`${base}/sign-up`, { waitUntil: "networkidle" });
      await page.getByLabel("Name").fill("Ada Student");
      await page.getByLabel("Email").fill(email);
      await page.getByLabel(/Password/).fill("walkthrough-pass-1");
      await click(/Create account|Sign up/);
      await page.waitForURL(/\/dashboard/, { timeout: 30_000 });
    });
    await step("Today, first run (Start here points at the semester; a topic course is a secondary action)", "dashboard-first-run", async () => {
      await page.waitForSelector("text=Set up your semester");
      await page.getByRole("link", { name: "Start a new course" }).first().click();
      await page.waitForURL(/\/courses\/new$/);
    });

    // ---- 2. start-course states: generating, refused, failed, limited
    await step("Start course: generating screen while a new topic is built", "start-generating", async () => {
      await page.getByLabel("What do you want to learn?").fill("medieval castles");
      await page.getByLabel(/What kind of subject/).selectOption("physics");
      await page.getByLabel("Low", { exact: false }).first().check();
      await click("Start learning", true);
      await page.waitForSelector("text=Building your course", { timeout: 10_000 });
      return { stepsShown: await page.locator(".steps-list li").count() };
    });
    await step("Start course: refused topic suggests the closest supported ones", "start-refused", async () => {
      await page.waitForSelector("text=We can't build that one yet", { timeout: 30_000 });
      return { suggestions: await page.locator(".chips li").count() };
    });
    await step("Start course: failed build offers a retry", "start-failed", async () => {
      await page.getByLabel("What do you want to learn?").fill("Python for loops");
      await click("Start learning", true);
      await page.waitForSelector("text=We couldn't finish your course", { timeout: 30_000 });
    });
    await step("Start course: daily limit says when to come back", "start-limited", async () => {
      // Attempts 3 to 5 use up the allowance (castles and loops were 1 and 2); the next one is refused up front.
      for (const topic of ["algebra word problems", "chemical bonds", "light and mirrors", "sorting lists"]) {
        await page.getByLabel("What do you want to learn?").fill(topic);
        await click(/Start learning|Try again/);
        await page.waitForSelector("[role=alert] h2", { timeout: 30_000 });
        await page.waitForLoadState("networkidle");
      }
      await page.waitForSelector("text=You've reached today's limit", { timeout: 10_000 });
    });

    // ---- 3. recursion course: diagnostic
    await step("Start the hand-written recursion course with a target date", null, async () => {
      await page.getByRole("button", { name: "Use the recursion course", exact: true }).click();
      await page.getByLabel("Medium", { exact: false }).first().check();
      const target = new Date(Date.now() + 21 * 86_400_000).toISOString().slice(0, 10);
      await page.getByLabel("Target date (optional)").fill(target);
      await click("Start learning", true);
      await stage("Checking where to start");
      return { targetDate: target };
    });
    await step("Diagnostic: a check, not a test (question 1)", "diagnostic-question", async () => {
      await page.waitForSelector(".question-box");
    });
    await step("Diagnostic: answering \"I don't know\"", null, async () => {
      await answer("dontknow");
      await page.waitForSelector("text=Question 2 of");
    });
    await step("Diagnostic: wrong answers until the check ends", null, async () => {
      const checking = async (): Promise<boolean> => (await page.locator(".session-top .stage-pill").first().innerText()).toLowerCase().includes("checking");
      for (let i = 0; i < 10 && (await checking()); i++) {
        const questionId = await page.evaluate(() => document.querySelector<HTMLInputElement>('.question-box + form input[name="questionId"]')?.value ?? "");
        if (questionId === "") throw new Error("The diagnostic question has no question ID");
        await answer("wrong", "Guessing");
        await page.waitForFunction((previous) => {
          const stage = document.querySelector(".session-top .stage-pill")?.textContent?.toLowerCase();
          const current = document.querySelector<HTMLInputElement>('.question-box + form input[name="questionId"]')?.value;
          return stage !== undefined && (!stage.includes("checking") || (current !== undefined && current !== previous));
        }, questionId, { timeout: 120_000 });
      }
      await stage("Lesson");
    });

    // ---- 4. teaching, practice, hints, report
    await step("Teaching: one small lesson, streamed", "teaching", async () => {
      await page.getByRole("button", { name: "Try a question" }).waitFor({ state: "visible", timeout: 30_000 });
    });
    await click("Try a question", true);
    await stage("Practice");
    await step("Practice: question with answer help and confidence", "practice-question", async () => {
      await page.waitForSelector(".question-box");
    });
    await step("Hints: progressive reveal, and the full solution is gated behind a warning", "hints-ladder", async () => {
      for (let level = 1; level <= 4; level++) {
        await page.getByRole("button", { name: new RegExp(`Show hint ${String(level)}:`) }).click();
        await page.waitForSelector(`text=Hint ${String(level)} of 5`, { timeout: 30_000 });
      }
      await page.getByRole("button", { name: /Show hint 5:/ }).click();
      await page.waitForSelector("text=This shows the whole solution");
      return { fullSolutionRequiresConfirmation: true };
    });
    await page.getByRole("button", { name: "Not yet" }).click();
    await step("Report a question: reason, note, and the promise that grades are unaffected", "report-question", async () => {
      await page.getByRole("button", { name: "Report a problem with this question" }).click();
      // A wrong-key report disputes the key (D-15). Use an ambiguity report before testing graded feedback.
      await page.getByLabel("The question is confusing or ambiguous").check();
      await page.getByLabel("Tell us more (optional)").fill("Please clarify which value the question asks for.");
      await click("Send report", true);
      await page.waitForSelector("text=Thanks. We will check this question");
      // The report opens in a sheet (V-003); its thanks state stays up until it is closed.
      await click("Done", true);
      await page.waitForSelector(".report-sent");
    });

    // ---- 5. feedback, reteach, retry, prerequisite check
    await step("Feedback: wrong answer, inline", "feedback-incorrect", async () => {
      await answer("wrong", "Certain");
      await stage("Feedback");
    });
    await step("Reteach: another way to see it", "reteach", async () => {
      await click("See another explanation", true);
      await stage("Another way to see it");
      await page.getByRole("button", { name: "Try a fresh question" }).waitFor({ state: "visible", timeout: 30_000 });
    });
    await click("Try a fresh question", true);
    await stage("Try again");
    await step("Keyboard only: answer, hint, submit, continue (no mouse)", null, async () => {
      const q = findQuestion(await questionText());
      const indicators: boolean[] = [];
      if (q.answer_type === "multiple_choice") {
        const options = q.options ?? [];
        const wrong = options.findIndex((o) => o.id !== q.expected_answer);
        indicators.push(await focusVia("input[name=response]"));
        for (let i = 0; i < wrong; i++) await page.keyboard.press("ArrowDown");
      } else {
        indicators.push(await focusVia("#response"));
        await page.keyboard.type("999");
      }
      indicators.push(await focusVia("input[name=selfReportedConfidence]"));
      await page.keyboard.press("ArrowRight");
      const chosen = await page.evaluate(() => document.querySelector<HTMLInputElement>("input[name=selfReportedConfidence]:checked")?.value ?? "");
      if (chosen !== "medium") throw new Error(`keyboard confidence choice gave "${chosen}", expected medium`);
      indicators.push(await focusVia("button", "Show hint 1:"));
      await page.keyboard.press("Enter");
      await page.waitForSelector("text=Hint 1 of 5", { timeout: 30_000 });
      indicators.push(await focusVia("button", "Submit answer", true));
      await page.keyboard.press("Enter");
      await stage("Feedback");
      indicators.push(await focusVia("button", "Check an earlier idea"));
      await page.keyboard.press("Enter");
      await stage("Quick check on foundations");
      return { reachedByKeyboardOnly: true, everyFocusedControlShowedAnIndicator: indicators.every(Boolean), focusIndicators: indicators };
    });
    await step("Prerequisite check: two misses in a row", "prerequisite-check", async () => {
      await stage("Quick check on foundations");
    });
    await click(/^Review /);
    await stage("Lesson");
    await page.getByRole("button", { name: "Try a question" }).waitFor({ state: "visible", timeout: 30_000 });
    await click("Try a question", true);
    await stage("Practice");

    // ---- 6. correct answer, transfer, mastery
    await step("Feedback: correct answer", "feedback-correct", async () => {
      await answer("right", "Certain");
      await stage("Feedback");
    });
    await step("Transfer: a question in a new situation", "transfer-question", async () => {
      await click("Try a new situation", true);
      await stage("A new situation");
    });
    await step("Mastery update: state, evidence, what is missing, what it unlocks", "mastery-update", async () => {
      await answer("right", "Certain");
      await stage("Feedback");
      await click("See my progress", true);
      await stage("Mastery update");
      await page.waitForSelector("text=What this is based on");
      return { proficient: (await page.getByText("Proficient").count()) > 0 };
    });
    await step("Pause and resume keep the place", "paused", async () => {
      await page.getByLabel("Session options").click();
      await page.getByRole("button", { name: "Pause and come back later" }).click();
      await stage("Paused");
    });
    await click("Resume where I stopped", true);
    await stage("Mastery update");

    // ---- 7. session summary, dashboard, course, concept
    await step("Session summary: what moved, what is weak, next step", "session-summary", async () => {
      await page.getByLabel("Session options").click();
      await page.getByRole("link", { name: "Session summary" }).first().click();
      await page.waitForURL(/\/summary/);
      await page.waitForSelector("text=What moved");
    });
    await step("Dashboard: next-best action, courses, weak areas, activity", "dashboard", async () => {
      await page.goto(`${base}/dashboard`, { waitUntil: "networkidle" });
      await page.waitForSelector("text=Start here");
    });
    let courseHref = "";
    await step("Course detail: progress, queue, concepts", "course-detail", async () => {
      await page.getByRole("link", { name: /^Recursion/ }).first().click();
      await page.waitForURL(/\/courses\/[^/]+$/);
      await page.waitForSelector("text=Your path");
      courseHref = new URL(page.url()).pathname;
    });
    await step("Concept mastery: evidence, remaining weakness, recent answers", "concept-mastery", async () => {
      await page.goto(`${base}${courseHref}/concepts/functions`, { waitUntil: "networkidle" });
      await page.waitForSelector("text=What is still missing");
    });

    // ---- 8. notes and print view
    await step("Study notes written for the concept", "notes", async () => {
      await click("Write my study notes", true);
      await page.waitForSelector("text=Key ideas", { timeout: 30_000 });
    });
    await step("Study notes print view (print media)", "notes-print", async () => {
      await page.emulateMedia({ media: "print" });
      return { printHidesChrome: !(await page.getByRole("button", { name: "Print" }).isVisible()) };
    });
    await page.emulateMedia({ media: "screen" });

    // ---- 9. review session after a week
    await step("A week passes (history aged by 8 days) and a review is due", "dashboard-review-due", async () => {
      const status = await age(8);
      if (status !== 200) throw new Error(`could not age the history: HTTP ${String(status)}`);
      await page.goto(`${base}/dashboard`, { waitUntil: "networkidle" });
      await page.waitForSelector("text=/reviews? due/");
      await page.getByRole("button", { name: /Start review/ }).first().waitFor({ state: "visible" });
    });
    await step("Review hub", "review-hub", async () => {
      await page.getByRole("link", { name: "All reviews" }).click();
      await page.waitForURL(/\/review$/);
      await page.waitForSelector("text=Due now");
    });
    await step("Review session: fresh question, one nudge at most", "review-question", async () => {
      await page.getByRole("button", { name: /Start review/ }).first().click();
      await page.waitForSelector(".session-top .stage-pill:has-text(\"Review 1 of\")", { timeout: 30_000 });
      return { hintsOffered: await page.getByRole("button", { name: /Show hint 2/ }).count() };
    });
    await step("Review feedback", "review-feedback", async () => {
      await answer("right", "Certain");
      await stage("Review feedback");
    });
    await step("Review results: MASTERED through the same mastery rules", "review-results", async () => {
      await click(/See my review results/);
      await stage("Review results");
      await page.waitForSelector("text=Mastered");
    });
    await click("Finish review", true);
    await page.waitForSelector("text=Review finished");

    // ---- 10. admin queue with the report
    await step("Admin: reported question and behaviour flags feed the review queue", "admin-queue", async () => {
      await page.goto(`${base}/admin`, { waitUntil: "networkidle" });
      await page.getByRole("button", { name: /Check recent answers/ }).click();
      await page.waitForSelector("text=questions meet a flag rule");
      await page.waitForSelector("#admin-list-heading:has-text(\"Question reports\")");
      return { reportListed: (await page.getByText("1 report").count()) > 0 };
    });

    // ---- 11. mobile width
    viewport = "mobile";
    await page.setViewportSize(MOBILE);
    await step("Mobile: dashboard", "mobile-dashboard", async () => {
      await page.goto(`${base}/dashboard`, { waitUntil: "networkidle" });
    });
    await step("Mobile: course detail", "mobile-course", async () => {
      await page.goto(`${base}${courseHref}`, { waitUntil: "networkidle" });
    });
    await step("Mobile: concept mastery and notes", "mobile-concept", async () => {
      await page.goto(`${base}${courseHref}/concepts/functions`, { waitUntil: "networkidle" });
    });
    await step("Mobile: start a new course", "mobile-new-course", async () => {
      await page.goto(`${base}/courses/new`, { waitUntil: "networkidle" });
    });
    await step("Mobile: a learning question with hints", "mobile-session", async () => {
      await page.goto(`${base}${courseHref}`, { waitUntil: "networkidle" });
      await page.getByRole("button", { name: /^Start( anyway)?$/ }).first().click();
      await stage("Checking where to start");
    });
  } catch (e) {
    failure = e instanceof Error ? e.message : String(e);
  }
  return { steps, consoleErrors, email, failure };
}

// Class-drops browser run (CD-009): sign up, enrol, add a class from five pictures and pasted notes, read the analysis, accept an extra
// topic, start learning, make class notes, then build a custom course and grow its map with a second class. Phone-sized, with two 320px
// width checks. Same shape as run.ts: a one-off `next dev` in fake mode that this script always stops.
//   bun e2e/class-drops.ts        (from apps/web; needs Playwright with Chromium on NODE_PATH, as in the dev container)
import { spawn } from "node:child_process";
import { mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";
import { auditPage, axeScan, type AxeResult, type PageAudit } from "./audit";
import type { Chromium, Page } from "./playwright-types";

const here = dirname(fileURLToPath(import.meta.url));
const webDir = resolve(here, "..");
const docs = resolve(webDir, "../../docs");
const date = process.env["E2E_DATE"] ?? "2026-12-09";
const port = Number(process.env["E2E_PORT"] ?? 3518);
const base = `http://localhost:${String(port)}`;
const email = "student@example.test";
const jobsSecret = "class-drops-jobs-secret-not-for-production";
const outDir = join(docs, `e2e-${date}`);
const MODULE_CODE = "STA111";

const { chromium } = createRequire(import.meta.url)("playwright") as { chromium: Chromium };

const server = spawn("bun", ["x", "next", "dev", "-p", String(port)], {
  cwd: webDir,
  env: { ...process.env, TUTORIO_E2E_FAKE: "1", DATABASE_URL: "", BETTER_AUTH_SECRET: "walkthrough-secret-not-for-production-0123456789", BETTER_AUTH_URL: base, ADMIN_EMAILS: email, JOBS_SECRET: jobsSecret, NEXT_TELEMETRY_DISABLED: "1" },
  stdio: ["ignore", "pipe", "pipe"],
  // Its own process group, so stopping it also stops the next-server child that `bun x` leaves behind.
  detached: true,
});
const serverLog: string[] = [];
for (const stream of [server.stdout, server.stderr]) stream.on("data", (d: Buffer) => serverLog.push(d.toString()));

async function waitForServer(): Promise<void> {
  for (let i = 0; i < 120; i++) {
    try {
      if ((await fetch(`${base}/sign-in`)).ok) return;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`server did not start:\n${serverLog.join("")}`);
}

/** A valid PNG `width` pixels wide and 8 high. The fake transcriber tells the five pictures apart by this width. */
function png(width: number): Buffer {
  const crc = (buf: Buffer): number => {
    let c = ~0;
    for (const byte of buf) {
      c ^= byte;
      for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
    return ~c >>> 0;
  };
  const chunk = (type: string, data: Buffer): Buffer => {
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc(body), body.length + 4);
    return out;
  };
  const height = 8;
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3, 235)]);
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

interface StepRecord { n: number; name: string; url: string; screenshot: string | null; viewport: string; ok: boolean; error?: string; audit?: PageAudit; axe?: AxeResult; notes?: Record<string, unknown> }
interface WidthCheck { where: string; width: number; scrollWidth: number; ok: boolean }

async function run(): Promise<{ steps: StepRecord[]; consoleErrors: string[]; widthChecks: WidthCheck[]; failure: string | null }> {
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const steps: StepRecord[] = [];
  const consoleErrors: string[] = [];
  const widthChecks: WidthCheck[] = [];
  let failure: string | null = null;
  try {
    const page: Page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
    page.on("console", (m) => {
      // Resource 404s for favicons and the like are not application errors.
      if (m.type() === "error" && !/favicon|Failed to load resource/.test(m.text())) consoleErrors.push(m.text());
    });
    page.on("pageerror", (e) => consoleErrors.push(e.message));
    let n = 0;

    /** Runs due jobs now; the run has no cron, and the pages also kick jobs themselves. */
    const tick = async (): Promise<void> => {
      await fetch(`${base}/api/jobs/tick`, { method: "POST", headers: { "x-jobs-secret": jobsSecret } });
    };
    /** Reloads (ticking jobs each round) until the text shows. */
    const settle = async (text: string, what: string, timeoutMs = 120_000): Promise<void> => {
      const end = Date.now() + timeoutMs;
      for (;;) {
        await tick();
        await page.goto(page.url(), { waitUntil: "networkidle" });
        if ((await page.getByText(text, { exact: false }).count()) > 0) return;
        if (Date.now() > end) throw new Error(`timed out waiting for ${what} ("${text}") at ${new URL(page.url()).pathname}: ${(await page.locator("body").innerText()).slice(0, 300)}`);
        await new Promise((r) => setTimeout(r, 1_500));
      }
    };
    const checkWidth = async (where: string): Promise<void> => {
      await page.setViewportSize({ width: 320, height: 640 });
      const scrollWidth = await page.evaluate(() => document.scrollingElement?.scrollWidth ?? 0);
      widthChecks.push({ where, width: 320, scrollWidth, ok: scrollWidth <= 320 });
      await page.setViewportSize({ width: 390, height: 844 });
    };
    const step = async (name: string, shot: string | null, fn: () => Promise<unknown>, fullPage = true): Promise<void> => {
      n += 1;
      const rec: StepRecord = { n, name, url: "", screenshot: null, viewport: "mobile", ok: false };
      steps.push(rec);
      try {
        const notes = await fn();
        if (typeof notes === "object" && notes !== null) rec.notes = notes as Record<string, unknown>;
        rec.url = new URL(page.url()).pathname;
        if (shot !== null) {
          rec.screenshot = `${String(n).padStart(2, "0")}-${shot}.png`;
          await page.screenshot({ path: join(outDir, rec.screenshot), fullPage });
        }
        rec.audit = await auditPage(page);
        rec.axe = await axeScan(page);
        rec.ok = rec.axe.blocking === 0;
        if (!rec.ok) rec.error = `axe: ${rec.axe.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => `${v.id} (${v.impact}): ${v.targets.join(" | ")}`).join("; ")}`;
      } catch (e) {
        rec.error = e instanceof Error ? e.message : String(e);
        rec.url = new URL(page.url()).pathname;
        await page.screenshot({ path: join(outDir, `${String(n).padStart(2, "0")}-FAILED.png`) }).catch(() => undefined);
        throw e;
      }
    };
    const addClass = async (title: string, widths: number[], text: string): Promise<void> => {
      await page.getByRole("button", { name: "Add a class", exact: true }).first().click();
      await page.getByLabel("Title", { exact: true }).fill(title);
      if (widths.length > 0) await page.locator('input[type=file]').first().setInputFiles(widths.map((w) => ({ name: `board-${String(w)}.png`, mimeType: "image/png", buffer: png(w) })));
      await page.getByLabel("Or paste your notes").fill(text);
    };
    const submitClass = async (): Promise<void> => {
      await page.getByRole("button", { name: "Add class", exact: true }).click();
      await page.getByRole("button", { name: "Done", exact: true }).waitFor({ timeout: 120_000 });
    };

    try {
      await step("Sign up", "sign-up", async () => {
        await page.goto(`${base}/sign-up`, { waitUntil: "networkidle" });
        await page.getByLabel("Name").fill("Ada Student");
        await page.getByLabel("Email").fill(email);
        await page.getByLabel(/Password/).fill("walkthrough-pass-1");
        await page.getByRole("button", { name: /Create account|Sign up/ }).first().click();
        await page.waitForURL(/\/dashboard/, { timeout: 30_000 });
      }, false);

      await step(`Enrol in ${MODULE_CODE}`, "semester-enrolled", async () => {
        await page.goto(`${base}/semester`, { waitUntil: "networkidle" });
        // A first visit shows the where-do-you-study picker; Continue loads the courses.
        if ((await page.getByRole("button", { name: "Continue", exact: true }).count()) > 0) await page.getByRole("button", { name: "Continue", exact: true }).click();
        await page.getByRole("button", { name: `Enrolled in ${MODULE_CODE}` }).first().click();
        await page.waitForFunction((code: string) => document.querySelector(`button[aria-label="Enrolled in ${code}"]`)?.getAttribute("aria-pressed") === "true", MODULE_CODE, { timeout: 30_000 });
      });

      await step("Open the course page", "course-page", async () => {
        await page.getByRole("link", { name: new RegExp(MODULE_CODE) }).first().click();
        await page.waitForURL(/\/semester\/[^/]+$/, { timeout: 30_000 });
        await page.getByRole("button", { name: "Add a class", exact: true }).first().waitFor();
      });
      const modulePath = new URL(page.url()).pathname;

      await step("Add a class: sheet filled with five pictures and pasted Granola-style notes", "add-class-filled", async () => {
        await addClass("Week 3 lecture", [101, 102, 103, 104, 105], "Granola notes, week 3\n\nCovered: the lecturer repeated the main idea with a second example and a definition.\n\nNovel: partitioning a list around a pivot, then recursing on both halves.");
        const files = await page.locator(".add-class-list li").count();
        if (files !== 5) throw new Error(`expected 5 queued pictures (pasted text is queued on submit), saw ${String(files)}`);
        return { queuedItems: files };
      }, false);
      await step("Add a class sheet at 320px wide", null, async () => {
        await checkWidth("add-class-sheet");
        const last = widthChecks[widthChecks.length - 1];
        if (last === undefined || !last.ok) throw new Error(`Add a class sheet overflows at 320px (scrollWidth ${String(last?.scrollWidth)})`);
        return last;
      });
      await step("Add a class: every file read", "add-class-done", async () => {
        await submitClass();
      }, false);
      await step("Close the sheet and open the class", "course-with-class", async () => {
        await page.getByRole("button", { name: "Done", exact: true }).click();
        await page.goto(`${base}${modulePath}`, { waitUntil: "networkidle" });
        await page.getByRole("link", { name: /Week 3 lecture/ }).first().click();
        await page.waitForURL(/\/drops\//, { timeout: 30_000 });
      });
      const classPath = new URL(page.url()).pathname;

      await step("Class page: ready and analysed (covered, revise first, extra topics)", "class-page", async () => {
        await settle("What this class covered", "analysis");
        const text = await page.locator("body").innerText();
        const covered = await page.locator("#covered-heading + ul li, #covered-heading ~ ul li").count();
        if (!text.includes("Worth revising first") || !text.includes("Extra topics from your class")) throw new Error("class page lacks the revise-first or extra-topics section");
        if (text.includes("Nothing here matched the course topics yet.")) throw new Error("nothing was covered; the picture mapping did not match any concept");
        if (text.includes("No extra topics were found.")) throw new Error("no extra topics were found from the unmatched pictures");
        return { coveredRows: covered, status: text.includes("Ready") ? "Ready" : "unknown" };
      });
      await step("Class page at 320px wide", null, async () => {
        await checkWidth("class-page");
        const last = widthChecks[widthChecks.length - 1];
        if (last === undefined || !last.ok) throw new Error(`class page overflows at 320px (scrollWidth ${String(last?.scrollWidth)})`);
        return last;
      });
      await step("Accept an extra topic", "topic-accepted", async () => {
        await page.getByRole("button", { name: /^Accept/ }).first().click();
        await page.getByText("Added to your topics", { exact: false }).first().waitFor({ timeout: 30_000 });
      });
      await step("Learn this class: start the next topic", "learn-queue", async () => {
        await page.goto(`${base}${classPath}`, { waitUntil: "networkidle" });
        const queued = await page.locator(".drop-queue-list li").count();
        await page.locator(".drop-queue").getByRole("button").first().click();
        await page.waitForURL(/\/learn\//, { timeout: 60_000 });
        return { queuedTopics: queued };
      });
      await step("Make class notes and open them", "class-notes", async () => {
        await page.goto(`${base}${classPath}`, { waitUntil: "networkidle" });
        // A click before the page has hydrated does nothing, so click again until the button shows it is working.
        for (let tries = 0; tries < 6; tries += 1) {
          await page.getByRole("button", { name: "Make class notes", exact: true }).click();
          await page.waitForFunction((t) => document.body.innerText.includes(t), "This takes a minute", { timeout: 4_000 }).then(() => true, () => false).then((started) => { if (started) tries = 99; });
        }
        if (!(await page.locator("body").innerText()).includes("This takes a minute")) throw new Error(`class notes did not start: ${(await page.locator("body").innerText()).slice(-400)}`);
        await settle("Your class notes are ready", "class notes", 120_000).catch(async () => {
          // The ready line is only shown right after the job; the page then offers the link instead.
          await page.goto(`${base}${classPath}`, { waitUntil: "networkidle" });
        });
        await page.getByRole("link", { name: "View class notes", exact: true }).click();
        await page.waitForURL(/\/notes$/, { timeout: 30_000 });
        const text = await page.locator("body").innerText();
        if (!text.includes("Your class in one page")) throw new Error(`notes page did not show the notes: ${text.slice(0, 200)}`);
      });

      await step("Custom course: add my own course", "custom-course-form", async () => {
        await page.goto(`${base}/semester`, { waitUntil: "networkidle" });
        await page.getByRole("button", { name: "Add my own course", exact: true }).click();
        await page.getByLabel("School").fill("Test University");
        await page.getByLabel("Course code").fill("CSC201");
        await page.getByLabel("Course title").fill("Algorithms and sorting");
        await page.getByRole("button", { name: "Add course", exact: true }).click();
        // Adding a course opens its page straight away.
        await page.waitForURL(/\/semester\/[^/]+$/, { timeout: 30_000 });
        await page.getByText("No topics yet", { exact: false }).first().waitFor({ timeout: 30_000 });
      });
      let before = 0;
      const topicCount = async (): Promise<number> => page.locator('[data-testid="concept-list"] li').count();
      /** Reloads (ticking jobs each round) until the course's topic list has more than `than` entries. */
      const waitForTopics = async (than: number, what: string, timeoutMs = 120_000): Promise<number> => {
        const end = Date.now() + timeoutMs;
        for (;;) {
          await tick();
          await page.goto(page.url(), { waitUntil: "networkidle" });
          const count = await topicCount();
          if (count > than) return count;
          if (Date.now() > end) throw new Error(`timed out waiting for ${what}: ${String(count)} topics, wanted more than ${String(than)}`);
          await new Promise((r) => setTimeout(r, 1_500));
        }
      };
      await step("Custom course: first class builds the map", "custom-first-class", async () => {
        await addClass("Sorting, part 1", [], "Novel: a pivot splits a list so that smaller items go left and larger items go right.\n\nNovel: merge sort halves a list, sorts each half and merges them.");
        await submitClass();
        await page.getByRole("button", { name: "Done", exact: true }).click();
        // The title and class name already say "Sorting", so wait on the topic list itself.
        before = await waitForTopics(0, "first map topics");
        return { topicsAfterFirstClass: before };
      });
      await step("Custom course: a second class grows the map", "custom-grown", async () => {
        await addClass("Sorting, part 2", [], "Novel: binary search halves a sorted list on every step and so needs only log n looks.");
        await submitClass();
        await page.getByRole("button", { name: "Done", exact: true }).click();
        const after = await waitForTopics(before, "the map to grow", 90_000);
        return { topicsBefore: before, topicsAfter: after };
      });
    } catch (e) {
      failure = e instanceof Error ? e.message : String(e);
    }
  } finally {
    await browser.close();
  }
  return { steps, consoleErrors, widthChecks, failure };
}

const started = Date.now();
let result: Awaited<ReturnType<typeof run>> | null = null;
let failure: string | null = null;
try {
  await waitForServer();
  result = await run();
} catch (e) {
  failure = e instanceof Error ? e.message : String(e);
} finally {
  if (server.pid !== undefined) process.kill(-server.pid, "SIGTERM");
}
failure ??= result?.failure ?? null;

mkdirSync(docs, { recursive: true });
const shots = (() => {
  try {
    return readdirSync(outDir).filter((f) => f.endsWith(".png"));
  } catch {
    return [];
  }
})();
const bytes = shots.reduce((total, f) => total + statSync(join(outDir, f)).size, 0);
const steps = result?.steps ?? [];
const widthChecks = result?.widthChecks ?? [];
const report = {
  title: "Browser run-through: class drops (CD-009)",
  date,
  mode: "next dev server, in-process PGlite database, fake model provider (no keys, no network, no traces)",
  command: "cd apps/web && bun e2e/class-drops.ts",
  viewport: { mobile: "390x844", deviceScaleFactor: 2, narrow: "320 wide, checked on the class page and the Add a class sheet" },
  durationSeconds: Math.round((Date.now() - started) / 1000),
  passed: failure === null && steps.length > 0 && steps.every((s) => s.ok) && widthChecks.length === 2 && widthChecks.every((w) => w.ok),
  failure,
  stepCount: steps.length,
  consoleErrors: result?.consoleErrors ?? [],
  widthChecks,
  axe: {
    engine: "axe-core, rules tagged wcag2a, wcag2aa, wcag21a, wcag21aa, run on every step's final state",
    screensScanned: steps.filter((s) => s.axe !== undefined).length,
    failsOn: "serious or critical",
    details: steps.flatMap((s) => (s.axe === undefined ? [] : s.axe.violations.map((v) => ({ step: `${String(s.n)} ${s.name}`, ...v })))),
  },
  structuralFindings: steps.flatMap((s) => {
    const a = s.audit;
    if (a === undefined) return [];
    return [
      ...(a.overflowX ? [`${String(s.n)} ${s.name}: horizontal overflow`] : []),
      ...(a.h1Count !== 1 ? [`${String(s.n)} ${s.name}: ${String(a.h1Count)} h1 elements`] : []),
      ...(a.mainCount !== 1 ? [`${String(s.n)} ${s.name}: ${String(a.mainCount)} main landmarks`] : []),
      ...(a.controlsWithoutName.length > 0 ? [`${String(s.n)} ${s.name}: controls without an accessible name: ${a.controlsWithoutName.join(", ")}`] : []),
      ...(a.imagesWithoutAlt > 0 ? [`${String(s.n)} ${s.name}: ${String(a.imagesWithoutAlt)} images without alt`] : []),
    ];
  }),
  screenshots: { folder: `docs/e2e-${date}`, count: shots.length, totalKilobytes: Math.round(bytes / 1024) },
  steps,
  notVerified: [
    "Visual design was not judged by a person; screenshots are evidence of what rendered, not of quality.",
    "The pictures are generated blank PNGs and the model replies are scripted, so reading real handwriting or boards, topic clustering and note quality with real models are not covered.",
    "Screen-reader speech was not heard by anyone, and keyboard-only use was not exercised in this run.",
  ],
};
writeFileSync(join(docs, `E2E_VALIDATION_${date}.json`), JSON.stringify(report, null, 2) + "\n");
console.log(JSON.stringify({ passed: report.passed, steps: report.stepCount, failure: report.failure, findings: report.structuralFindings, widthChecks, consoleErrors: report.consoleErrors.length }, null, 2));
if (!report.passed) {
  console.error(serverLog.join("").slice(-3000));
  process.exit(1);
}

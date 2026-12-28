// Browser run-through (Q-005): starts `next dev` in fake mode (the mode refuses to run under NODE_ENV=production), walks the whole loop in
// Chromium, and writes dated screenshots plus a validation record under docs/.
//   bun e2e/run.ts         (from apps/web; needs Playwright with Chromium on NODE_PATH, as in the dev container)
// Everything runs in-process: an in-memory Postgres (PGlite) and a fake model provider. No keys, no network, no traces.
import { spawn } from "node:child_process";
import { mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Chromium } from "./playwright-types";
import { walkthrough } from "./walkthrough";

const here = dirname(fileURLToPath(import.meta.url));
const webDir = resolve(here, "..");
const docs = resolve(webDir, "../../docs");
const date = process.env["E2E_DATE"] ?? new Date().toISOString().slice(0, 10);
const port = Number(process.env["E2E_PORT"] ?? 3517);
const base = `http://localhost:${String(port)}`;
const email = "student@example.test";
const outDir = join(docs, `e2e-${date}`);

const { chromium } = createRequire(import.meta.url)("playwright") as { chromium: Chromium };

const server = spawn("bun", ["x", "next", "dev", "-p", String(port)], {
  cwd: webDir,
  env: {
    ...process.env,
    TUTORIO_E2E_FAKE: "1",
    DATABASE_URL: "",
    BETTER_AUTH_SECRET: "walkthrough-secret-not-for-production-0123456789",
    BETTER_AUTH_URL: base,
    ADMIN_EMAILS: email,
    NEXT_TELEMETRY_DISABLED: "1",
  },
  stdio: ["ignore", "pipe", "pipe"],
});
const serverLog: string[] = [];
for (const stream of [server.stdout, server.stderr]) stream.on("data", (d: Buffer) => serverLog.push(d.toString()));

async function waitForServer(): Promise<void> {
  for (let i = 0; i < 120; i++) {
    try {
      const res = await fetch(`${base}/sign-in`);
      if (res.ok) return;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`server did not start:\n${serverLog.join("")}`);
}

const started = Date.now();
let failure: string | null = null;
let result: Awaited<ReturnType<typeof walkthrough>> | null = null;
try {
  await waitForServer();
  const browser = await chromium.launch({ headless: true });
  try {
    result = await walkthrough(browser, base, outDir, email);
  } finally {
    await browser.close();
  }
} catch (e) {
  failure = e instanceof Error ? e.message : String(e);
} finally {
  server.kill("SIGTERM");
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
const bytes = shots.reduce((n, f) => n + statSync(join(outDir, f)).size, 0);
const steps = result?.steps ?? [];
const report = {
  title: "Browser run-through (Q-005)",
  date,
  mode: "next dev server, in-process PGlite database, fake model provider (no keys, no network, no traces)",
  command: "cd apps/web && bun e2e/run.ts",
  viewport: { desktop: "1100x900", mobile: "390x844", deviceScaleFactor: 1 },
  durationSeconds: Math.round((Date.now() - started) / 1000),
  passed: failure === null && steps.length > 0 && steps.every((s) => s.ok),
  failure,
  stepCount: steps.length,
  consoleErrors: result?.consoleErrors ?? [],
  axe: (() => {
    const all = steps.flatMap((s) => (s.axe === undefined ? [] : s.axe.violations.map((v) => ({ step: `${String(s.n)} ${s.name}`, viewport: s.viewport, ...v }))));
    const count = (impact: string): number => all.filter((v) => v.impact === impact).length;
    return {
      engine: "axe-core 4.10.2, rules tagged wcag2a, wcag2aa, wcag21a, wcag21aa, run on every step's final state",
      screensScanned: steps.filter((s) => s.axe !== undefined).length,
      violations: { critical: count("critical"), serious: count("serious"), moderate: count("moderate"), minor: count("minor") },
      failsOn: "serious or critical",
      details: all,
    };
  })(),
  keyboardOnly: steps.find((s) => s.name.startsWith("Keyboard only"))?.notes ?? null,
  structuralFindings: steps.flatMap((s) => {
    const a = s.audit;
    if (a === undefined) return [];
    return [
      ...(a.overflowX ? [`${String(s.n)} ${s.name}: horizontal overflow at ${s.viewport} width`] : []),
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
    "Screen-reader speech was not heard by anyone. Axe checks contrast only where it can compute it (not text over images or gradients), and it cannot judge whether the experience makes sense to a person.",
    "Keyboard-only use was exercised on one path (answer, hint, submit, continue) by a script, not by a person using assistive technology.",
    "The model replies are scripted, so teaching quality, hint quality and grading with real models are not covered (see Q-002).",
  ],
};
writeFileSync(join(docs, `E2E_VALIDATION_${date}.json`), JSON.stringify(report, null, 2) + "\n");
console.log(JSON.stringify({ passed: report.passed, steps: report.stepCount, failure: report.failure, findings: report.structuralFindings, axe: report.axe.violations, consoleErrors: report.consoleErrors.length }, null, 2));
if (!report.passed) {
  console.error(serverLog.join("").slice(-3000));
  process.exit(1);
}

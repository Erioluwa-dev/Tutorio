import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { and, eq } from "drizzle-orm";
import { createDb } from "../client";
import { user } from "../schema";

// Drives a headless Chrome against a running production build (default http://localhost:3502) using a
// temporary account in the configured database, which is deleted afterwards by exact id and email.
// Usage (from packages/db, with the web app already serving a production build):
//   bun --env-file=../../.env.local src/audit/browser.ts
// Env: AUDIT_BASE_URL (default http://localhost:3502), CHROME_PATH. Writes AUDIT_BROWSER_*.json and screenshots
// under docs/ and exits 1 on any failed step or cleanup.
const url = process.env["DATABASE_URL"];
if (url === undefined || url === "") throw new Error("DATABASE_URL is not set; add it to the repo-root .env.local");

const base = process.env["AUDIT_BASE_URL"] ?? "http://localhost:3502";
const chromePath = process.env["CHROME_PATH"] ?? "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const docs = join(import.meta.dirname, "../../../../docs");
const email = `audit-${crypto.randomUUID()}@example.invalid`;
const password = `Audit-${crypto.randomUUID()}!`;
const events: { label: string; data: unknown }[] = [];

function log(label: string, data: unknown = {}): void {
  events.push({ label, data });
  console.log(JSON.stringify({ label, data }));
}
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

interface Pending {
  resolve: (result: unknown) => void;
  reject: (e: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

// Page waits may legitimately take 45s, so a single CDP request is bounded just above that.
const REQUEST_TIMEOUT_MS = 60_000;
interface CdpPage {
  type: string;
  webSocketDebuggerUrl: string;
}

const profile = await mkdtemp(join(tmpdir(), "tutorio-audit-"));
const chrome = spawn(
  chromePath,
  ["--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check", `--user-data-dir=${profile}`, "--remote-debugging-port=9227", "--window-size=1440,1000", "about:blank"],
  { stdio: "ignore", windowsHide: true },
);
let chromeError: Error | undefined;
chrome.on("error", (e) => {
  chromeError = e;
  rejectAll(e);
});

let ws: WebSocket | undefined;
let auditUserId: string | undefined;
let signupAttempted = false;
let failed = false;
let count = 0;
const pending = new Map<number, Pending>();

function socket(): WebSocket {
  if (ws === undefined) throw new Error("CDP socket is not connected");
  return ws;
}

function rejectAll(e: Error): void {
  for (const [id, p] of pending) {
    clearTimeout(p.timer);
    p.reject(e);
    pending.delete(id);
  }
}

function send(method: string, params: unknown = {}): Promise<unknown> {
  const id = ++count;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`CDP ${method} timed out after ${String(REQUEST_TIMEOUT_MS / 1000)}s`));
    }, REQUEST_TIMEOUT_MS);
    pending.set(id, { resolve, reject, timer });
    try {
      socket().send(JSON.stringify({ id, method, params }));
    } catch (e) {
      clearTimeout(timer);
      pending.delete(id);
      reject(e instanceof Error ? e : new Error("CDP send failed"));
    }
  });
}

async function evaluate(expression: string): Promise<unknown> {
  const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (typeof r === "object" && r !== null) {
    if ("exceptionDetails" in r) throw new Error(`page script failed: ${JSON.stringify(r.exceptionDetails)}`);
    if ("result" in r && typeof r.result === "object" && r.result !== null && "value" in r.result) return r.result.value;
  }
  return undefined;
}

async function wait(expression: string, seconds = 30): Promise<void> {
  const ok = await evaluate(
    `(async()=>{const stop=Date.now()+${String(seconds * 1000)};while(Date.now()<stop){if(${expression})return true;await new Promise(r=>setTimeout(r,200));}return false;})()`,
  );
  if (ok !== true) throw new Error(`Timed out: ${expression}`);
}

async function nav(path: string): Promise<void> {
  const target = new URL(path, base).href;
  await send("Page.navigate", { url: target });
  await wait(`location.href === ${JSON.stringify(target)} && document.readyState === "complete"`);
}

async function click(text: string): Promise<void> {
  await evaluate(
    `(()=>{const b=[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===${JSON.stringify(text)});if(!b)throw new Error('missing button');b.click();})()`,
  );
}

async function fill(values: Record<string, string>): Promise<void> {
  await evaluate(
    `(()=>{const values=${JSON.stringify(values)};for(const [name,val] of Object.entries(values)){const el=document.querySelector('[name="'+name+'"]');if(!el)throw new Error('missing field '+name);if(el.type==='radio'){document.querySelector('[name="'+name+'"][value="'+val+'"]').click();}else{const proto=el.tagName==='SELECT'?HTMLSelectElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(proto,'value').set.call(el,val);el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}));}}})()`,
  );
}

async function screenshot(name: string): Promise<void> {
  const r = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  if (typeof r !== "object" || r === null || !("data" in r) || typeof r.data !== "string") throw new Error("screenshot returned no data");
  await writeFile(join(docs, `AUDIT_${name}_2026-10-18.png`), Buffer.from(r.data, "base64"));
}

async function pageSocketUrl(): Promise<string> {
  for (let i = 0; i < 50; i++) {
    if (chromeError !== undefined) throw new Error(`Chrome failed to start: ${chromeError.message}`);
    try {
      const pages = (await (await fetch("http://localhost:9227/json", { signal: AbortSignal.timeout(2_000) })).json()) as CdpPage[];
      const page = pages.find((p) => p.type === "page");
      if (page !== undefined) return page.webSocketDebuggerUrl;
    } catch {
      // Chrome is still starting; retry until the debugging port answers.
    }
    await sleep(200);
  }
  throw new Error("Chrome debugging port never became available");
}

function onMessage(e: MessageEvent): void {
  const m: unknown = JSON.parse(String(e.data));
  if (typeof m !== "object" || m === null || !("id" in m) || typeof m.id !== "number") return;
  const p = pending.get(m.id);
  if (p === undefined) return;
  clearTimeout(p.timer);
  pending.delete(m.id);
  if ("error" in m && typeof m.error === "object" && m.error !== null && "message" in m.error) p.reject(new Error(String(m.error.message)));
  else p.resolve("result" in m ? m.result : undefined);
}

try {
  const socketUrl = await pageSocketUrl();
  const connection = new WebSocket(socketUrl);
  ws = connection;
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => { reject(new Error("CDP connection timed out")); }, REQUEST_TIMEOUT_MS);
    connection.onopen = () => {
      clearTimeout(timer);
      resolve();
    };
    connection.onerror = () => {
      clearTimeout(timer);
      reject(new Error("CDP connection failed"));
    };
    connection.onclose = () => {
      clearTimeout(timer);
      reject(new Error("CDP connection closed before opening"));
    };
  });
  connection.onmessage = onMessage;
  connection.onclose = () => {
    rejectAll(new Error("CDP socket closed"));
  };
  connection.onerror = () => {
    rejectAll(new Error("CDP socket error"));
  };
  await send("Page.enable");
  await send("Runtime.enable");

  await nav("/");
  log("landing", { heading: await evaluate('document.querySelector("h1")?.textContent') });
  await screenshot("LANDING");

  await nav("/sign-up");
  await fill({ name: "Tutorio Audit", email, password });
  signupAttempted = true;
  await evaluate('document.querySelector("form").requestSubmit()');
  await wait('location.pathname === "/dashboard" && document.body.innerText.includes("Welcome")', 45);
  const id = await evaluate('(async()=>{const s=await(await fetch("/api/auth/get-session")).json();return s.user.id;})()');
  if (typeof id !== "string") throw new Error("could not read the audit user id");
  auditUserId = id;
  log("signup-dashboard", { hasStartForm: await evaluate('!!document.querySelector("[name=topic]")') });

  await fill({ topic: "recursion", goal: "class", level: "beginner", selfReportedConfidence: "low" });
  await evaluate('document.querySelector("form").requestSubmit()');
  await wait('location.pathname.startsWith("/learn/") && document.body.innerText.includes("Question")', 45);
  log("start-course", { route: await evaluate("location.pathname") });

  for (let i = 0; i < 8; i++) {
    if ((await evaluate('document.body.innerText.includes("A quick check")')) !== true) break;
    const progress = await evaluate('document.querySelector("[aria-label=Progress]")?.textContent');
    await click("I don't know");
    await wait('!document.querySelector("button:disabled")', 45);
    await wait(
      `document.querySelector('[aria-label=Progress]')?.textContent !== ${JSON.stringify(progress)} || !document.body.innerText.includes('A quick check')`,
      45,
    );
  }
  log("after-diagnostic", { text: await evaluate("document.body.innerText.slice(0,900)") });
  await screenshot("SESSION");

  const stepLabel = await evaluate('[...document.querySelectorAll("button")].map(b=>b.textContent.trim()).find(t=>t!=="Pause")');
  if (typeof stepLabel === "string") {
    await click(stepLabel);
    await wait('!!document.querySelector("button[name=dontKnow]")', 45);
  }
  await click("Get a hint");
  await wait('document.body.innerText.includes("Hint 1:")', 30);
  log("hint", { shown: true });
  await click("Pause");
  await wait('document.body.innerText.includes("Resume")');
  log("pause", { ok: true });
  const resumeLabel = await evaluate('[...document.querySelectorAll("button")].map(b=>b.textContent.trim()).find(t=>t.includes("Resume"))');
  if (typeof resumeLabel !== "string") throw new Error("resume button not found");
  await click(resumeLabel);
  await wait('!!document.querySelector("button[name=dontKnow]")');
  log("resume", { ok: true });
  await click("I don't know");
  await wait('document.body.innerText.includes("Here is how that went")', 45);
  log("feedback", { shown: true });

  await nav("/dashboard");
  await wait('document.body.innerText.includes("Your progress")');
  log("dashboard-after-course", {
    hasStartForm: await evaluate('!!document.querySelector("[name=topic]")'),
    hasResume: await evaluate('document.body.innerText.includes("Pick up where you left off")'),
  });
  await screenshot("DASHBOARD");

  await nav("/learn/audit-nonexistent");
  const notFound = await evaluate('document.body.innerText.includes("404")');
  log("invalid-session", { notFound });
  if (notFound !== true) throw new Error("invalid session did not show the not-found page");
  await nav("/dashboard");
  await click("Sign out");
  await wait('location.pathname === "/sign-in"');
  log("signout", { ok: true });
  await fill({ email, password });
  await evaluate('document.querySelector("form").requestSubmit()');
  await wait('location.pathname === "/dashboard" && document.body.innerText.includes("Your progress")', 45);
  log("signin-persistence", { ok: true });
} catch (e) {
  failed = true;
  log("browser-error", { message: e instanceof Error ? e.message : "unknown" });
} finally {
  if (signupAttempted) {
    try {
      const db = createDb(url);
      // Signup can succeed even when the following session lookup fails. Recover only
      // this run's random-email account, then retain the exact ID+email delete guard.
      if (auditUserId === undefined) {
        const [account] = await db.select({ id: user.id }).from(user).where(eq(user.email, email)).limit(1);
        auditUserId = account?.id;
      }
      if (auditUserId !== undefined) {
        const deleted = await db.delete(user).where(and(eq(user.id, auditUserId), eq(user.email, email))).returning({ id: user.id });
        log("cleanup-account", { deleted: deleted.length });
        if (deleted.length !== 1) throw new Error("temporary audit account was not deleted");
      }
    } catch (e) {
      failed = true;
      log("cleanup-error", { message: e instanceof Error ? e.message : "unknown" });
    }
  }
  if (ws?.readyState === WebSocket.OPEN) {
    await send("Browser.close").catch(() => undefined);
    try {
      ws.close();
    } catch {
      // The socket is already gone; killing the process below still ends the browser.
    }
  }
  chrome.kill();
  // This exact directory was created by mkdtemp for this audit's browser profile.
  if (profile.startsWith(join(tmpdir(), "tutorio-audit-"))) await rm(profile, { recursive: true, force: true }).catch(() => undefined);
  await writeFile(join(docs, "AUDIT_BROWSER_2026-10-18.json"), JSON.stringify(events, null, 2));
}
process.exit(failed ? 1 : 0);

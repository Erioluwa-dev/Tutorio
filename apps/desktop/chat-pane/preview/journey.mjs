// Headless walk through the chat-first journey in Dev Mode: the app shell (ui/index.html with the committed chat-pane
// bundle) over file://, with preview/fake-tauri.js injected before the page's scripts and ?state=journey chaining the
// scenes. One page per viewport and colour scheme; real clicks and typing; one line per step. Exits 1 on any failed
// step or console/page error. Screenshots: JOURNEY_SHOTS (default the k009 scratch dir), <point>-<size>-<scheme>.png.
// A last pass runs the journey on emulated macOS 12 WebKit (preview/old-webkit.js), then checks two sends in a row and a
// hung run stopped with Stop. Finally a renderer is made to throw on purpose: the pane must show its error boundary,
// log the error to the run log, and come back with Reload chat. A mock left past its deadline must show its results.
// Usage: node preview/journey.mjs   (or: bun run journey)
import { createRequire } from "node:module"
import { mkdirSync } from "node:fs"
import { fileURLToPath } from "node:url"
import path from "node:path"

const require = createRequire(import.meta.url)
const { chromium } = require("playwright")

const here = path.dirname(fileURLToPath(import.meta.url))
const shell = "file://" + path.resolve(here, "../../ui/index.html") + "?state=journey"
const fake = path.join(here, "fake-tauri.js")
const oldWebKit = path.join(here, "old-webkit.js")
const out = process.env.JOURNEY_SHOTS ?? "/tmp/claude-0/s/319360076642/scratchpad/k009"
mkdirSync(out, { recursive: true })

// The default window (tauri.conf.json) and the minimum one; below 1020px the plan covers the thread instead of sitting beside it.
const sizes = { wide: { width: 1120, height: 660 }, narrow: { width: 720, height: 560 } }
const schemes = ["light", "dark"]
const TARGET = "80"
const STEP_MS = 10_000

const expect = async (cond, what) => { if (!(await cond)) throw new Error(what) }

// Conversations opened earlier stay mounted but hidden, so every lookup is limited to the one showing.
const shown = (page) => page.locator(".chat-pane:visible")
const composer = (page) => shown(page).getByLabel("Message your study agent")

const STA111 = "STA111 Descriptive Statistics"
const openCourse = (page, title) => page.locator("#course-navigation button", { hasText: title }).click()

// After the journey: the general conversation, where the fake answers every send.
const extras = [
  ["send-twice", async (page) => {
    await page.locator("#nav-chat").click()
    const box = composer(page)
    const replies = shown(page).locator(".chat-body", { hasText: "variance and standard deviation" })
    for (const text of ["What is a quartile?", "And a decile?"]) {
      await box.waitFor({ timeout: STEP_MS })
      await expect(box.isEnabled(), "the message box stayed disabled after a reply")
      await box.fill(text)
      await shown(page).getByRole("button", { name: "Send" }).click()
      await shown(page).locator(".chat-body", { hasText: text }).waitFor({ timeout: STEP_MS })
      await page.getByRole("status").filter({ hasText: "replying" }).waitFor({ state: "detached", timeout: STEP_MS }).catch(() => undefined)
      await shown(page).locator(".chat-pending").waitFor({ state: "detached", timeout: STEP_MS })
      const top = await shown(page).locator(".chat-body").evaluate((body, sent) => {
        const list = [...body.querySelectorAll(".an-message-list *")].filter((el) => el.childElementCount === 0 && el.textContent === sent)
        const last = list.at(-1)
        return last ? { at: last.getBoundingClientRect().top - body.getBoundingClientRect().top, height: body.clientHeight } : null
      }, text)
      await expect(top !== null && top.at >= 0 && top.at < top.height, `the sent message is out of view after its reply: ${JSON.stringify(top)}`)
    }
    await replies.waitFor({ timeout: STEP_MS })
    const pane = await page.locator("#chat-pane-root .chat-pane:visible").count()
    await expect(pane === 1, "the chat pane went blank")
    return "sent two messages in a row; both replies arrived in view and the pane stayed drawn"
  }],
  ["stop", async (page) => {
    const box = composer(page)
    await box.fill("[hang] Explain skewness")
    await shown(page).getByRole("button", { name: "Send" }).click()
    const stop = shown(page).getByRole("button", { name: "Stop" })
    await stop.waitFor({ timeout: STEP_MS })
    await stop.click()
    await shown(page).locator(".chat-pending").waitFor({ state: "detached", timeout: STEP_MS })
    await expect(box.isEnabled(), "the message box is still disabled after Stop")
    const draft = await box.inputValue()
    await expect(draft === "[hang] Explain skewness", `the draft was not returned: "${draft}"`)
    await expect(box.evaluate((el) => el === document.activeElement), "focus left the message box after Stop")
    return "a run that never ends was stopped; the message box is usable and holds the draft"
  }],
]

const steps = [
  ["chat", async (page) => {
    await openCourse(page, STA111)
    const box = composer(page)
    await box.click()
    await box.pressSequentially("Help me prep for STA111, my exam is in January", { delay: 5 })
    await shown(page).getByRole("button", { name: "Send" }).click()
    const live = page.getByRole("list", { name: "What your study agent is doing" })
    await live.waitFor({ timeout: STEP_MS })
    const reply = shown(page).locator(".chat-body", { hasText: "I filled in your exam details" })
    await reply.waitFor({ timeout: STEP_MS })
    await shown(page).locator(".chat-steps-done summary").last().click()
    const done = page.getByRole("list", { name: "What your study agent did" }).last()
    const rows = await done.locator("li").count()
    await expect(rows === 3, `expected 3 finished agent steps, saw ${rows}`)
    return `sent a message, saw the agent's steps run and ${rows} finished steps with the reply`
  }],
  ["setup", async (page) => {
    const canvas = shown(page).locator(".chat-live-card section.setup:not(.diagnostic):not(.session)")
    await canvas.waitFor({ timeout: STEP_MS })
    const goal = page.locator("#chat-goal-slot .chat-goal")
    const before = (await goal.textContent()) ?? ""
    const target = canvas.getByLabel("Target score", { exact: true })
    await target.click()
    await target.press("ControlOrMeta+a")
    await target.press("Backspace")
    await target.pressSequentially(TARGET, { delay: 20 })
    await expect((await canvas.locator(".setup-target-grade").textContent()) === "Grade A", "grade did not follow the target")
    return { before, shot: async () => {
      await canvas.getByRole("button", { name: "Confirm" }).click()
      await page.locator("#chat-goal-slot .chat-goal", { hasText: `Target ${TARGET}%,` }).waitFor({ timeout: STEP_MS })
      await page.locator(".chat-card-line", { hasText: /./ }).first().waitFor({ timeout: STEP_MS })
      return `set the target to ${TARGET}% in the setup card, confirmed; goal "${before}" -> "${(await goal.textContent()) ?? ""}"`
    } }
  }],
  ["diagnostic", async (page) => {
    const start = page.getByRole("button", { name: "Start diagnostic" })
    await start.waitFor({ timeout: STEP_MS })
    await start.click()
    // Right, wrong (the mean, not the median), right: as the fake's comments expect.
    const picks = ["The total of all frequencies up to and including that class", "15.1", "Standard deviation"]
    for (const [i, pick] of picks.entries()) {
      await page.locator(".diag-count", { hasText: `Question ${i + 1} of 3` }).waitFor({ timeout: STEP_MS })
      await page.locator(".diag-option", { hasText: pick }).click()
      await page.getByRole("button", { name: "Check" }).click()
      await page.locator(".diag-feedback").waitFor({ timeout: STEP_MS })
      // The plan card must be in before See results, which opens the plan too: the results have to stay in view with it.
      if (i === picks.length - 1) await shown(page).locator(".chat-card-ref", { hasText: "Your plan" }).waitFor({ timeout: STEP_MS })
      await page.getByRole("button", { name: i < picks.length - 1 ? "Next question" : "See results" }).click()
    }
    await page.waitForTimeout(500)
    await page.locator(".diag-results").waitFor({ timeout: STEP_MS })
    const score = (await page.locator(".diag-score").textContent()) ?? ""
    await expect(score.includes("2 of 3 correct"), `unexpected score "${score}"`)
    const rows = await page.locator(".diag-results li").count()
    await expect(rows === 3, `expected 3 result rows, saw ${rows}`)
    return `started the diagnostic, answered 3 questions, results: ${score}`
  }],
  ["plan", async (page) => {
    // The plan card arrives with the last diagnostic comment; its row and the goal button open the same plan.
    const row = shown(page).locator(".chat-card-ref", { hasText: "Your plan" })
    await row.waitFor({ timeout: STEP_MS })
    await row.click()
    const verdict = page.locator(".plan-verdict")
    await verdict.waitFor({ timeout: STEP_MS })
    await page.getByRole("button", { name: "Close plan" }).click()
    await verdict.waitFor({ state: "detached", timeout: STEP_MS })
    await expect(row.evaluate((el) => el === document.activeElement), "closing the plan did not return focus to its row")
    const pill = page.locator("#chat-goal-slot .chat-goal")
    await pill.click()
    await verdict.waitFor({ timeout: STEP_MS })
    await expect((await pill.getAttribute("aria-expanded")) === "true", "the goal button does not say the plan is open")
    const text = (await verdict.textContent()) ?? ""
    await expect(text.includes(`${Number(TARGET) - 48} points short of an A`), `verdict does not follow the target: "${text}"`)
    const days = await page.locator(".plan-week > li").count()
    await expect(days === 3, `expected 3 planned sessions, saw ${days}`)
    return `opened the plan: "${text}", ${days} sessions this week`
  }],
  ["session", async (page) => {
    await page.getByRole("button", { name: "Start today's session" }).click()
    const canvas = page.locator("section.session")
    await canvas.waitFor({ timeout: STEP_MS })
    await canvas.locator(".diag-option").first().waitFor({ timeout: STEP_MS })
    const title = ((await canvas.locator(".setup-title").textContent()) ?? "").trim()
    // Answer once so the shot shows a chosen option and its feedback, not only an untouched question.
    const option = canvas.locator(".diag-option").first()
    await option.click()
    await expect((await option.getAttribute("aria-checked")) === "true", "the chosen option is not marked as chosen")
    await canvas.getByRole("button", { name: "Check" }).click()
    await canvas.locator(".diag-feedback").waitFor({ timeout: STEP_MS })
    await canvas.locator(".diag-help", { hasText: "Help from the chat means" }).waitFor({ timeout: STEP_MS })
    // Asking the chat mid-set: the card says it no longer counts as soon as the reply lands.
    await composer(page).fill("What is a price index?")
    await shown(page).getByRole("button", { name: "Send" }).click()
    await canvas.locator(".diag-help", { hasText: "You had help from the chat" }).waitFor({ timeout: STEP_MS })
    return `started today's session ("${title}"), answered the first question, saw its feedback and the set marked as helped after a reply`
  }],
  ["workspace", async (page) => {
    // A half-typed message and an unsaved draft both survive moving between the course's tabs, without a save prompt.
    const box = composer(page)
    await box.fill("Half a thought")
    await page.locator("#tab-draft").click()
    const draft = page.locator("#draft-content")
    await draft.waitFor({ timeout: STEP_MS })
    await draft.fill("Unsaved line")
    await page.locator("#tab-chat").click()
    await box.waitFor({ timeout: STEP_MS })
    await expect(!(await page.locator("#dirty-dialog").isVisible()), "switching to the conversation asked about the draft")
    await expect((await box.inputValue()) === "Half a thought", "the typed message was lost")
    // Leaving the course does ask; Keep editing goes back to the draft.
    await page.locator("#nav-today").click()
    await page.locator("#keep-editing").click()
    await draft.waitFor({ timeout: STEP_MS })
    await expect((await draft.inputValue()) === "Unsaved line", "the draft was lost")
    await page.locator("#nav-chat").click()
    await page.locator("#discard-draft").click()
    await expect((await composer(page).inputValue()) === "", "the general conversation shows the course's message")
    await openCourse(page, STA111)
    await expect((await composer(page).inputValue()) === "Half a thought", "the course's typed message was lost")
    await composer(page).fill("")
    return "typed text and an unsaved draft survived switching tabs; leaving the course asked first"
  }],
]

async function walk(browser, size, scheme, legacy = false) {
  const context = await browser.newContext({ viewport: sizes[size], deviceScaleFactor: 2, colorScheme: scheme })
  if (legacy) await context.addInitScript({ path: oldWebKit })
  await context.addInitScript({ path: fake })
  const page = await context.newPage()
  const errors = []
  page.on("console", (m) => { if (m.type() === "error") errors.push(`console: ${m.text()}`) })
  page.on("pageerror", (e) => { errors.push(`page: ${e.message}`) })
  const label = `${size}-${scheme}${legacy ? "-webkit15" : ""}`
  const lines = []
  let failed = false
  try {
    await page.goto(shell)
    try {
      await page.locator("#course-navigation button", { hasText: "STA111" }).waitFor({ timeout: STEP_MS })
      await composer(page).waitFor({ timeout: STEP_MS })
    } catch (e) {
      const why = errors.length ? errors.join("; ") : String(e.message).split("\n")[0]
      return { lines: [`FAIL ${label} 0 open: the chat pane did not draw: ${why}`], failed: true }
    }
    for (const [i, [point, run]] of [...steps, ...extras].entries()) {
      let line
      try {
        const result = await run(page)
        const shot = () => page.screenshot({ path: path.join(out, `${point}-${size}-${scheme}${legacy ? "-webkit15" : ""}.png`) })
        await page.waitForTimeout(250)
        await shot()
        line = typeof result === "string" ? result : await result.shot()
      } catch (e) {
        failed = true
        lines.push(`FAIL ${label} ${i + 1} ${point}: ${String(e.message).split("\n")[0]}`)
        break
      }
      if (errors.length) { failed = true; lines.push(`FAIL ${label} ${i + 1} ${point}: ${errors.join("; ")}`); break }
      lines.push(`ok   ${label} ${i + 1} ${point}: ${line}`)
    }
  } finally {
    await context.close()
  }
  return { lines, failed }
}

// Makes a renderer throw: GFM's lookbehind regexes fail while window.__fault is set, but the lookbehind probe passes,
// so the markdown fallback does not step in. Also records what the pane asks the backend to log.
function fault() {
  window.__fault = true
  window.__logged = []
  const NativeRegExp = window.RegExp
  window.RegExp = new Proxy(NativeRegExp, {
    construct(target, args) {
      const source = args[0] instanceof NativeRegExp ? args[0].source : String(args[0])
      if (window.__fault && source !== "(?<!a)b" && /\(\?<[!=]/.test(source)) throw new SyntaxError("Invalid regular expression: invalid group specifier name")
      return Reflect.construct(target, args)
    },
  })
  const invoke = window.__TAURI__.core.invoke
  window.__TAURI__.core.invoke = (command, args) => {
    if (command === "log_ui_event") window.__logged.push(args)
    return invoke(command, args)
  }
}

async function boundaryCheck(browser) {
  const context = await browser.newContext({ viewport: sizes.wide, deviceScaleFactor: 2 })
  await context.addInitScript({ path: fake })
  await context.addInitScript(fault)
  const page = await context.newPage()
  try {
    await page.goto(shell.replace("state=journey", "state=empty"))
    await composer(page).waitFor({ timeout: STEP_MS })
    await composer(page).fill("What is a median?")
    await shown(page).getByRole("button", { name: "Send" }).click()
    const crashed = page.locator(".chat-crashed")
    await crashed.waitFor({ timeout: STEP_MS })
    await expect(crashed.getByText("Chat hit an error").isVisible(), "the boundary did not say the chat hit an error")
    await expect((await crashed.textContent())?.includes("Invalid regular expression"), "the boundary does not show the error message")
    await page.screenshot({ path: path.join(out, "boundary-wide-light.png") })
    const logged = await page.evaluate(() => window.__logged)
    await expect(logged.some((e) => e.kind === "chat_pane_error" && e.detail.includes("Invalid regular expression")), `the error was not logged: ${JSON.stringify(logged)}`)
    await page.evaluate(() => { window.__fault = false })
    await page.getByRole("button", { name: "Reload chat" }).click()
    await shown(page).locator(".chat-body", { hasText: "variance and standard deviation" }).waitFor({ timeout: STEP_MS })
    await expect((await composer(page).isEnabled()), "the message box is disabled after Reload chat")
    return { lines: ["ok   boundary: a throwing renderer showed \"Chat hit an error\", was logged as chat_pane_error, and Reload chat brought the thread back"], failed: false }
  } catch (e) {
    return { lines: [`FAIL boundary: ${String(e.message).split("\n")[0]}`], failed: true }
  } finally {
    await context.close()
  }
}

/** A mock left alone past its deadline: it is marked and shows its results without another answer. */
async function timeUpCheck(browser) {
  const context = await browser.newContext({ viewport: sizes.wide })
  await context.addInitScript({ path: fake })
  const page = await context.newPage()
  try {
    await page.goto(shell.replace("state=journey", "state=mock&left=5"))
    await openCourse(page, STA111)
    await page.locator(".session-countdown").waitFor({ timeout: STEP_MS })
    const score = page.locator("section.session .diag-score")
    await score.waitFor({ timeout: STEP_MS })
    return { lines: [`ok   time up: a mock left past its deadline showed its results by itself: ${(await score.textContent()) ?? ""}`], failed: false }
  } catch (e) {
    return { lines: [`FAIL time up: ${String(e.message).split("\n")[0]}`], failed: true }
  } finally {
    await context.close()
  }
}

const browser = await chromium.launch()
let failed = false
try {
  // Each walk has its own browser context, so they run side by side.
  const runs = await Promise.all([
    ...Object.keys(sizes).flatMap((size) => schemes.map((scheme) => walk(browser, size, scheme))),
    walk(browser, "wide", "light", true),
    boundaryCheck(browser),
  ])
  // On its own: the clock starts at page load, so a busy machine must not eat the seconds before the countdown shows.
  runs.push(await timeUpCheck(browser))
  for (const run of runs) {
    for (const line of run.lines) console.log(line)
    failed ||= run.failed
  }
} finally {
  await browser.close()
}
console.log(failed ? "journey: FAILED" : `journey: passed; screenshots in ${out}`)
process.exit(failed ? 1 : 0)

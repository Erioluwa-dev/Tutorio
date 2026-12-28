import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

// app.js and council.js are classic scripts that query the whole document on load, so they can't run
// here without a DOM. This checks the Chat wiring in their source text instead.
const ui = join(import.meta.dir, "..", "..", "ui")
const read = (name: string) => readFileSync(join(ui, name), "utf8")
const html = read("index.html")
const app = read("app.js")
const council = read("council.js")
const study = read("study.js")

/** The body of `function name() { ... }`, up to the next top-level closing brace. */
function body(source: string, name: string): string {
  const start = source.indexOf(`function ${name}(`)
  expect(start).toBeGreaterThanOrEqual(0)
  const end = source.indexOf("\n}\n", start)
  return source.slice(start, end)
}

describe("Chat view wiring in the Dev Mode shell", () => {
  test("the sidebar lists Chat first, then Today, then Council", () => {
    const chat = html.indexOf('id="nav-chat"')
    const today = html.indexOf('id="nav-today"')
    const council = html.indexOf('id="nav-council"')
    expect(chat).toBeGreaterThan(0)
    expect(today).toBeGreaterThan(chat)
    expect(council).toBeGreaterThan(today)
  })

  test("Chat is the default view: its nav is current and its view shows at load", () => {
    const tag = (pattern: RegExp) => html.match(pattern)?.[0] ?? ""
    expect(tag(/<button[^>]*id="nav-chat"[^>]*>/)).toContain('aria-current="page"')
    expect(tag(/<button[^>]*id="nav-today"[^>]*>/)).not.toContain("aria-current")
    expect(tag(/<section id="chat-view"[^>]*>/)).not.toContain(" hidden")
    expect(tag(/<section id="today-view"[^>]*>/)).toContain(" hidden")
    expect(html.indexOf('id="chat-pane-root"')).toBeGreaterThan(html.indexOf('id="chat-view"'))
  })

  test("the app starts in Chat and mounts the pane on load", () => {
    expect(app).toMatch(/const state = \{[^}]*location: 'chat',/)
    // An embedded course returns early to its own setup; the standalone page goes on to Chat.
    expect(app).toMatch(/addEventListener\('DOMContentLoaded', \(\) => \{\s*if \(embeddedCourse\) \{[^}]*return;\s*\}\s*showChat\(/)
  })

  test("the pane's built css and js are linked by tag, not inlined", () => {
    expect(html).toContain('<link rel="stylesheet" href="chat-pane/chat-pane.css">')
    expect(html).toContain('<script src="chat-pane/chat-pane.js" defer></script>')
    expect(html).not.toMatch(/<script(?![^>]*\ssrc=)[^>]*>/)
    expect(html).not.toMatch(/<style[\s>]/)
  })

  test("each view hides the others", () => {
    expect(body(app, "showOnly")).toContain("for (const name of ['today', 'course', 'council', 'chat']) elements[`${name}-view`].hidden = name !== view")
    expect(body(app, "showConversation")).toContain("showOnly('chat')")
    expect(body(app, "showWorkspace")).toContain("showOnly('course')")
    expect(body(app, "showToday")).toContain("showOnly('today')")
    expect(body(council, "showCouncil")).toContain("showOnly('council')")
  })

  test("a conversation mounts the pane with its course, the goal's slot and the shell's actions", () => {
    expect(body(app, "showConversation")).toContain("mountChatPane()")
    const mount = body(app, "mountChatPane")
    expect(mount).toContain("window.TutorioChatPane?.mount(elements['chat-pane-root'], {")
    expect(mount).toContain("courseId: state.currentCourse?.id ?? null")
    expect(mount).toContain("header: elements['chat-goal-slot']")
    expect(html).toContain('id="chat-goal-slot"')
  })

  test("a course opens on its conversation; its tabs are Chat, then the workspace panes", () => {
    expect(body(app, "showCourse")).toMatch(/if \(!openNext\) \{\s*showConversation\(\)/)
    const tabs = [...html.matchAll(/<button[^>]*id="tab-([a-z]+)"/g)].map((m) => m[1])
    expect(tabs).toEqual(["chat", "draft", "study", "assessments", "readiness"])
    expect(app).toMatch(/elements\['tab-chat'\]\.addEventListener\('click'/)
  })

  test("switching to a course's conversation keeps the draft; leaving the course still asks about it", () => {
    expect(body(app, "openConversation")).toContain("transition(showConversation, { keepsDraft: true })")
    expect(app).toContain("if (!await prepareStudyDeparture() || (!keepsDraft && !await allowDeparture())) return false")
    expect(app).toMatch(/elements\['nav-chat'\][\s\S]{0,120}transition\(showChat\)/)
  })

  test("Study is re-read after the conversation, where the agent may have changed the course", () => {
    expect(body(app, "showConversation")).toContain("study.stale = true")
    expect(body(study, "showCoursePane")).toContain("if (study.stale) refreshStudy()")
  })

  test("updateLocation marks the general Chat current only while no course is open", () => {
    const update = body(app, "updateLocation")
    expect(update).toMatch(/for \(const page of \[[^\]]*'chat'[^\]]*\]\)/)
    expect(update).toContain("page === state.location && !state.currentCourse")
    expect(update).toContain("chat: 'Chat'")
  })

  test("every id the scripts read exists in the page", () => {
    // buildChatStatus adds these at load.
    const built = new Set(["chat-status", "chat-message", "retry-chat"])
    const ids = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]))
    const read = [app, study, council].flatMap((source) => [...source.matchAll(/elements\['([^']+)'\]/g)].map((m) => m[1] ?? ""))
    expect(read.filter((id) => !ids.has(id) && !built.has(id))).toEqual([])
  })
})

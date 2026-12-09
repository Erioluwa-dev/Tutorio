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
    expect(app).toMatch(/addEventListener\('DOMContentLoaded', \(\) => \{[^}]*showChat\(/)
  })

  test("the pane's built css and js are linked by tag, not inlined", () => {
    expect(html).toContain('<link rel="stylesheet" href="chat-pane/chat-pane.css">')
    expect(html).toContain('<script src="chat-pane/chat-pane.js" defer></script>')
    expect(html).not.toMatch(/<script(?![^>]*\ssrc=)[^>]*>/)
    expect(html).not.toMatch(/<style[\s>]/)
  })

  test("showChat shows only the chat view and mounts the pane", () => {
    const show = body(app, "showChat")
    expect(show).toContain("state.location = 'chat'")
    for (const view of ["today-view", "course-view", "council-view"]) expect(show).toContain(`elements['${view}'].hidden = true`)
    expect(show).toContain("elements['chat-view'].hidden = false")
    expect(show).toContain("window.TutorioChatPane?.mount(elements['chat-pane-root'])")
  })

  test("Today, a course and Council each hide the chat view", () => {
    expect(body(app, "showToday")).toContain("elements['chat-view'].hidden = true")
    expect(body(app, "showCourse")).toContain("elements['chat-view'].hidden = true")
    expect(body(council, "showCouncil")).toContain("elements['chat-view'].hidden = true")
  })

  test("updateLocation marks Chat current and names it in the breadcrumb", () => {
    const update = body(app, "updateLocation")
    expect(update).toMatch(/for \(const page of \[[^\]]*'chat'[^\]]*\]\)/)
    expect(update).toContain("chat: 'Chat'")
    expect(app).toMatch(/elements\['nav-chat'\]\.addEventListener\('click'/)
  })
})

// The pane's only contact with the backend: chat_view / chat_send (chat.rs, D-40) and list_courses. Tauri maps the
// camelCase `courseId` onto the commands' `course_id`; null means the general conversation.

export type Invoke = (command: string, args?: Record<string, unknown>) => Promise<unknown>

export interface ChatMessage {
  id: number
  role: "learner" | "agent"
  text: string
  created: string
}

export interface ChatView {
  messages: ChatMessage[]
  /** The no-CLI fix or a failed run's error; set only by a send, never stored. */
  notice: string | null
}

export interface Course {
  id: string
  title: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}

function isMessage(value: unknown): value is ChatMessage {
  if (!isRecord(value)) return false
  return typeof value.id === "number" && (value.role === "learner" || value.role === "agent") && typeof value.text === "string" && typeof value.created === "string"
}

function toView(value: unknown): ChatView {
  if (!isRecord(value)) return { messages: [], notice: null }
  const messages = Array.isArray(value.messages) ? value.messages.filter(isMessage) : []
  return { messages, notice: typeof value.notice === "string" ? value.notice : null }
}

export async function loadChat(invoke: Invoke, courseId: string | null): Promise<ChatView> {
  return toView(await invoke("chat_view", { courseId }))
}

/** Resolves once the agent's run ends, which can take minutes. Rejects only on input or storage errors. */
export async function sendChat(invoke: Invoke, courseId: string | null, text: string): Promise<ChatView> {
  return toView(await invoke("chat_send", { courseId, text }))
}

export async function loadCourses(invoke: Invoke): Promise<Course[]> {
  const items = await invoke("list_courses")
  if (!Array.isArray(items)) return []
  return items.flatMap((item: unknown) => (isRecord(item) && typeof item.id === "string" && typeof item.title === "string" ? [{ id: item.id, title: item.title }] : []))
}

/** Tauri rejects with the command's error string; anything else gets a generic line rather than "[object Object]". */
export function errorText(error: unknown): string {
  if (typeof error === "string") return error
  if (error instanceof Error) return error.message
  return "Something went wrong. Try again."
}

/** `withGlobalTauri` puts the API on window, as app.js reads it. */
export function tauriInvoke(): Invoke | null {
  const tauri = (window as { __TAURI__?: { core?: { invoke?: Invoke } } }).__TAURI__
  return tauri?.core?.invoke ?? null
}

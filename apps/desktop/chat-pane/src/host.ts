// The pane's only contact with the backend: chat_view / chat_send / chat_card_confirm / chat_card_dismiss (chat.rs,
// D-40), study_view for the goal header, and list_courses. Tauri maps camelCase args (`courseId`, `cardId`) onto the
// commands' snake_case parameters; a null course id means the general conversation.

export type Invoke = (command: string, args?: Record<string, unknown>) => Promise<unknown>

/** A goal setup as the agent proposed it, or as the learner edited it before confirming. */
export interface SetupPayload {
  examDate: string | null
  targetPercent: number
  preparedness: number
  hoursPerWeek: number
}

export type CardState = "proposed" | "confirmed" | "dismissed"

/** A change the agent proposed in chat (K-004). Nothing changes until the learner confirms it. */
export interface ChatCard {
  id: number
  kind: "setup"
  payload: SetupPayload
  state: CardState
  created: string
}

export interface ChatMessage {
  id: number
  role: "learner" | "agent"
  text: string
  created: string
  card: ChatCard | null
}

export interface ChatView {
  messages: ChatMessage[]
  /** The no-CLI fix or a failed run's error; set only by a send, never stored. */
  notice: string | null
}

/** The course goal the header shows, read from the study view. The server's grade is the source of truth. */
export interface Goal {
  title: string
  examDate: string | null
  targetPercent: number
  targetGrade: string
  preparedness: number
  hoursPerWeek: number
}

export interface CardResult extends ChatView {
  /** Set by a confirm: the course goal as saved. */
  goal: Goal | null
}

export interface Course {
  id: string
  title: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}

const isCount = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value)

function toPayload(value: unknown): SetupPayload | null {
  if (!isRecord(value)) return null
  const { examDate, targetPercent, preparedness, hoursPerWeek } = value
  if (!(examDate === null || typeof examDate === "string")) return null
  if (!isCount(targetPercent) || !isCount(preparedness) || !isCount(hoursPerWeek)) return null
  return { examDate, targetPercent, preparedness, hoursPerWeek }
}

function toCard(value: unknown): ChatCard | null {
  if (!isRecord(value) || typeof value.id !== "number" || value.kind !== "setup" || typeof value.created !== "string") return null
  const state = value.state
  if (state !== "proposed" && state !== "confirmed" && state !== "dismissed") return null
  const payload = toPayload(value.payload)
  return payload ? { id: value.id, kind: "setup", payload, state, created: value.created } : null
}

function toMessage(value: unknown): ChatMessage | null {
  if (!isRecord(value)) return null
  const { id, role, text, created } = value
  if (typeof id !== "number" || (role !== "learner" && role !== "agent") || typeof text !== "string" || typeof created !== "string") return null
  return { id, role, text, created, card: toCard(value.card) }
}

function toView(value: unknown): ChatView {
  if (!isRecord(value)) return { messages: [], notice: null }
  const messages = Array.isArray(value.messages) ? value.messages.flatMap((m: unknown) => toMessage(m) ?? []) : []
  return { messages, notice: typeof value.notice === "string" ? value.notice : null }
}

export function toGoal(value: unknown): Goal | null {
  if (!isRecord(value) || typeof value.title !== "string" || typeof value.targetGrade !== "string") return null
  const payload = toPayload(value)
  return payload ? { ...payload, title: value.title, targetGrade: value.targetGrade } : null
}

export async function loadChat(invoke: Invoke, courseId: string | null): Promise<ChatView> {
  return toView(await invoke("chat_view", { courseId }))
}

/** Resolves once the agent's run ends, which can take minutes. Rejects only on input or storage errors. */
export async function sendChat(invoke: Invoke, courseId: string | null, text: string): Promise<ChatView> {
  return toView(await invoke("chat_send", { courseId, text }))
}

/** Saves the learner's version of the setup. Rejects with the backend's text if the card is no longer proposed or a value is refused. */
export async function confirmCard(invoke: Invoke, cardId: number, payload: SetupPayload): Promise<CardResult> {
  const result = await invoke("chat_card_confirm", { cardId, payload })
  return { ...toView(result), goal: isRecord(result) ? toGoal(result.study) : null }
}

export async function dismissCard(invoke: Invoke, cardId: number): Promise<CardResult> {
  return { ...toView(await invoke("chat_card_dismiss", { cardId })), goal: null }
}

export async function loadGoal(invoke: Invoke, courseId: string): Promise<Goal | null> {
  return toGoal(await invoke("study_view", { courseId }))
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

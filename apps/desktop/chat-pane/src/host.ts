// The pane's only contact with the backend: chat_view / chat_send / chat_card_confirm / chat_card_dismiss (chat.rs,
// D-40), study_view for the goal header, and list_courses. Tauri maps camelCase args (`courseId`, `cardId`) onto the
// commands' snake_case parameters; a null course id means the general conversation. While a run works, the app emits
// STEPS_EVENT with the run's steps so far (K-003), and MESSAGE_EVENT when an agent comment arrives outside a send. A
// confirmed diagnostic is answered through diagnostic_current / diagnostic_answer (K-005). A shown plan card opens the
// readiness and week plan read from plan_view (K-006).

export type Invoke = (command: string, args?: Record<string, unknown>) => Promise<unknown>

/** window.__TAURI__.event.listen: resolves to the function that removes the handler. */
export type Listen = (event: string, handler: (event: { payload: unknown }) => void) => Promise<() => void>

/** Mirrors chat.rs STEPS_EVENT. */
export const STEPS_EVENT = "tutorio:chat-steps"

export type StepState = "running" | "done" | "failed"

/** One study tool call in plain language (chat.rs Step): never a tool or model name. */
export interface ChatStep {
  title: string
  detail: string
  state: StepState
}

/** A goal setup as the agent proposed it, or as the learner edited it before confirming. */
export interface SetupPayload {
  examDate: string | null
  targetPercent: number
  preparedness: number
  hoursPerWeek: number
}

export type CardState = "proposed" | "confirmed" | "dismissed"

export type QuestionKind = "choice" | "text" | "number" | "written" | "sql"

/** diagnostic_current: the question to show now. Never carries the expected answer. */
export interface DiagnosticQuestion {
  index: number
  total: number
  concept: string
  prompt: string
  /** The choices for a multiple-choice question; null means a typed answer. */
  options: string[] | null
  kind: QuestionKind
  /** A mock's deadline in epoch milliseconds (normalised from seconds); null for anything untimed. */
  deadline?: number | null
}

/** diagnostic_answer: how the code marked one answer, and the question after it (null when that was the last). */
export interface AnswerFeedback {
  /** Null while a mock holds back its marks: the answer is only saved. */
  correct: boolean | null
  expected: string | number | null
  explanation: string
  next: DiagnosticQuestion | null
}

export interface DiagnosticResult {
  concept: string
  prompt: string
  answer: string
  correct: boolean
  expected: string | number | null
  verdict: string
}

/** A proposed diagnostic carries only its concepts; a confirmed one adds its progress (status null until confirmed). */
export interface DiagnosticPayload {
  concepts: string[]
  status: "active" | "complete" | null
  total: number
  answered: number
  results: DiagnosticResult[]
  /** The study agent replied while a question was open, so that topic does not count toward readiness. */
  assisted: boolean
}

interface CardBase {
  id: number
  created: string
}

export interface SetupCard extends CardBase {
  kind: "setup"
  state: CardState
  payload: SetupPayload
}

export interface DiagnosticCard extends CardBase {
  kind: "diagnostic"
  state: CardState
  payload: DiagnosticPayload
}

export type SessionKind = "today" | "practice" | "mock"

/** A proposed session carries what it is; a confirmed one adds its progress like a diagnostic (status null until confirmed). */
export interface SessionPayload {
  sessionKind: SessionKind
  /** Null for the whole course, as a course mock is. */
  topic: string | null
  title: string
  minutes: number
  activityId: string | null
  status: "active" | "complete" | null
  total: number
  answered: number
  /** Marked results only: a mock's unmarked answers are not kept. */
  results: DiagnosticResult[]
  /** A mock's deadline in epoch milliseconds; null for untimed sessions. */
  deadline: number | null
  /** As on a diagnostic: helped from the chat, so it does not count toward readiness. */
  assisted: boolean
}

/** Today's session, a practice set or a mock exam (K-007), answered question by question like a diagnostic. */
export interface SessionCard extends CardBase {
  kind: "session"
  state: CardState
  payload: SessionPayload
}

/** Readiness and the week plan (K-006): only shown, never confirmed or dismissed. Its numbers come from plan_view. */
export interface PlanCard extends CardBase {
  kind: "plan"
  state: "shown"
}

/** A change the agent proposed in chat (K-004/K-005), or a plan it showed (K-006). Nothing changes until the learner confirms a proposal. */
export type ChatCard = SetupCard | DiagnosticCard | PlanCard | SessionCard

export interface PlanItem {
  dayLabel: string
  topic: string
  task: string
  minutes: number
}

export interface PlanTopic {
  name: string
  /** A mastery label from the learner model, e.g. unknown, introduced, developing, proficient, mastered. */
  mastery: string
  weightPercent: number
}

/** plan_view: where the learner stands against the target, mastery per topic, and this week's plan. */
export interface PlanView {
  courseId: string
  measuredPercent: number | null
  /** "48%", or "Not measured yet". */
  measuredLabel: string
  selfRated: { value: number; label: string } | null
  targetPercent: number
  targetGrade: string
  grade: string | null
  /** Points below the target; 0 on target, null when not measured. */
  gapPoints: number | null
  verdict: string
  selfRatingNote: string | null
  topics: PlanTopic[]
  hoursPerWeek: number | null
  daysLeft: number | null
  plan: PlanItem[]
  totalMinutes: number
}

export interface ChatMessage {
  id: number
  role: "learner" | "agent"
  text: string
  created: string
  card: ChatCard | null
  /** The steps the agent's run took before this reply, in call order; empty for learner messages. */
  steps: ChatStep[]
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

const isText = (value: unknown): value is string => typeof value === "string"
const toExpected = (value: unknown): string | number | null => (typeof value === "string" || typeof value === "number" ? value : null)

function toResult(value: unknown): DiagnosticResult | null {
  if (!isRecord(value)) return null
  const { concept, prompt, answer, correct, verdict } = value
  if (!isText(concept) || !isText(prompt) || typeof correct !== "boolean") return null
  const given = isText(answer) ? answer : typeof answer === "number" ? String(answer) : ""
  return { concept, prompt, answer: given, correct, expected: toExpected(value.expected), verdict: isText(verdict) ? verdict : "" }
}

/** `items` (the questions with their keys) is deliberately not read: the pane never holds an unanswered key. */
function toDiagnosticPayload(value: unknown): DiagnosticPayload | null {
  if (!isRecord(value) || !Array.isArray(value.concepts)) return null
  const concepts = value.concepts.filter(isText)
  const status = value.status === "active" || value.status === "complete" ? value.status : null
  const results = Array.isArray(value.results) ? value.results.flatMap((r: unknown) => toResult(r) ?? []) : []
  return { concepts, status, total: isCount(value.total) ? value.total : 0, answered: isCount(value.answered) ? value.answered : 0, results, assisted: value.assisted === true }
}

/** Epoch seconds read as milliseconds; anything below 1e12 cannot be a millisecond time after 2001. */
export function toDeadline(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return null
  return value < 1e12 ? value * 1000 : value
}

const SESSION_KINDS: readonly SessionKind[] = ["today", "practice", "mock"]
const isSessionKind = (value: unknown): value is SessionKind => SESSION_KINDS.some((k) => k === value)

/** `items` is not read here either: the pane never holds an unanswered key. */
function toSessionPayload(value: unknown): SessionPayload | null {
  if (!isRecord(value) || !isSessionKind(value.sessionKind)) return null
  const { title, minutes } = value
  const topic = value.topic ?? null
  if (!(topic === null || isText(topic)) || !isText(title)) return null
  const status = value.status === "active" || value.status === "complete" ? value.status : null
  const results = Array.isArray(value.results) ? value.results.flatMap((r: unknown) => toResult(r) ?? []) : []
  return {
    sessionKind: value.sessionKind,
    topic,
    title,
    minutes: typeof minutes === "number" && Number.isFinite(minutes) ? minutes : 0,
    activityId: isText(value.activityId) ? value.activityId : typeof value.activityId === "number" ? String(value.activityId) : null,
    status,
    total: isCount(value.total) ? value.total : 0,
    answered: isCount(value.answered) ? value.answered : 0,
    results,
    deadline: toDeadline(value.deadline),
    assisted: value.assisted === true,
  }
}

function toCard(value: unknown): ChatCard | null {
  if (!isRecord(value) || typeof value.id !== "number" || typeof value.created !== "string") return null
  const { id, state, created } = value
  if (value.kind === "plan") return state === "shown" ? { id, kind: "plan", state, created } : null
  if (state !== "proposed" && state !== "confirmed" && state !== "dismissed") return null
  if (value.kind === "setup") {
    const payload = toPayload(value.payload)
    return payload ? { id, kind: "setup", payload, state, created } : null
  }
  if (value.kind === "diagnostic") {
    const payload = toDiagnosticPayload(value.payload)
    return payload ? { id, kind: "diagnostic", payload, state, created } : null
  }
  if (value.kind === "session") {
    const payload = toSessionPayload(value.payload)
    return payload ? { id, kind: "session", payload, state, created } : null
  }
  return null
}

const QUESTION_KINDS: readonly QuestionKind[] = ["choice", "text", "number", "written", "sql"]
const isKind = (value: unknown): value is QuestionKind => QUESTION_KINDS.some((k) => k === value)

export function toQuestion(value: unknown): DiagnosticQuestion | null {
  if (!isRecord(value)) return null
  const { index, total, concept, prompt, kind } = value
  if (!isCount(index) || !isCount(total) || !isText(concept) || !isText(prompt) || !isKind(kind)) return null
  const options = Array.isArray(value.options) ? value.options.filter(isText) : null
  return { index, total, concept, prompt, options: options && options.length > 0 ? options : null, kind, deadline: toDeadline(value.deadline) }
}

function toFeedback(value: unknown): AnswerFeedback {
  if (!isRecord(value) || !(typeof value.correct === "boolean" || value.correct === null)) throw new Error("The answer could not be marked. Try again.")
  return { correct: value.correct, expected: toExpected(value.expected), explanation: isText(value.explanation) ? value.explanation : "", next: toQuestion(value.next) }
}

function toMessage(value: unknown): ChatMessage | null {
  if (!isRecord(value)) return null
  const { id, role, text, created } = value
  if (typeof id !== "number" || (role !== "learner" && role !== "agent") || typeof text !== "string" || typeof created !== "string") return null
  return { id, role, text, created, card: toCard(value.card), steps: toSteps(value.steps) }
}

function toStep(value: unknown): ChatStep | null {
  if (!isRecord(value)) return null
  const { title, detail, state } = value
  if (typeof title !== "string" || typeof detail !== "string") return null
  if (state !== "running" && state !== "done" && state !== "failed") return null
  return { title, detail, state }
}

function toSteps(value: unknown): ChatStep[] {
  return Array.isArray(value) ? value.flatMap((s: unknown) => toStep(s) ?? []) : []
}

/** Mirrors chat.rs MESSAGE_EVENT: an agent comment landed in a conversation outside a send. */
export const MESSAGE_EVENT = "tutorio:chat-message"

/**
 * Hands `onPayload` each payload of `event` for this conversation; events for another one are ignored. Returns the
 * cleanup for an effect: it removes the handler, also when the listen call has not resolved yet.
 */
function follow(listen: Listen, event: string, courseId: string | null, onPayload: (payload: Record<string, unknown>) => void): () => void {
  let stopped = false
  let unlisten: (() => void) | null = null
  listen(event, ({ payload }) => {
    if (stopped || !isRecord(payload) || (payload.courseId ?? null) !== courseId) return
    onPayload(payload)
  }).then(
    (remove) => {
      if (stopped) remove()
      else unlisten = remove
    },
    // Without the listener the pane still updates on its own sends.
    () => undefined,
  )
  return () => {
    stopped = true
    unlisten?.()
  }
}

/** Hands `onSteps` each step list the app emits for this conversation's run. */
export function followSteps(listen: Listen, courseId: string | null, onSteps: (steps: ChatStep[]) => void): () => void {
  return follow(listen, STEPS_EVENT, courseId, (payload) => { onSteps(toSteps(payload.steps)) })
}

/** Calls `onMessage` when the agent posts into this conversation outside a send; the pane then re-reads chat_view. */
export function followMessages(listen: Listen, courseId: string | null, onMessage: () => void): () => void {
  return follow(listen, MESSAGE_EVENT, courseId, () => { onMessage() })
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

/** Starts a proposed diagnostic. It takes no payload: the questions were fixed when the agent proposed it. */
export async function confirmDiagnostic(invoke: Invoke, cardId: number): Promise<CardResult> {
  const result = await invoke("chat_card_confirm", { cardId })
  return { ...toView(result), goal: null }
}

/** The question to answer now, or null once the diagnostic is finished. */
export async function loadQuestion(invoke: Invoke, cardId: number): Promise<DiagnosticQuestion | null> {
  return toQuestion(await invoke("diagnostic_current", { cardId }))
}

/** Marks one answer in code. Rejects with the backend's text (stale index, finished diagnostic) or on a malformed reply. */
export async function answerQuestion(invoke: Invoke, cardId: number, index: number, answer: string): Promise<AnswerFeedback> {
  return toFeedback(await invoke("diagnostic_answer", { cardId, index, answer }))
}

export async function dismissCard(invoke: Invoke, cardId: number): Promise<CardResult> {
  return { ...toView(await invoke("chat_card_dismiss", { cardId })), goal: null }
}

/** Opens today's planned session: resolves to the confirmed session card, or rejects with the backend's text (no plan yet). */
export async function startToday(invoke: Invoke, courseId: string): Promise<SessionCard> {
  const card = toCard(await invoke("start_today", { courseId }))
  if (card?.kind !== "session") throw new Error("Today's session could not be opened. Try again.")
  return card
}

export async function loadGoal(invoke: Invoke, courseId: string): Promise<Goal | null> {
  return toGoal(await invoke("study_view", { courseId }))
}

const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value)
const numberOrNull = (value: unknown): number | null => (isNumber(value) ? value : null)
const textOrNull = (value: unknown): string | null => (isText(value) ? value : null)

function toPlanItem(value: unknown): PlanItem | null {
  if (!isRecord(value)) return null
  const { dayLabel, topic, task, minutes } = value
  return isText(dayLabel) && isText(topic) && isText(task) && isNumber(minutes) ? { dayLabel, topic, task, minutes } : null
}

function toPlanTopic(value: unknown): PlanTopic | null {
  if (!isRecord(value)) return null
  const { name, mastery, weightPercent } = value
  return isText(name) && isText(mastery) && isNumber(weightPercent) ? { name, mastery, weightPercent } : null
}

export function toPlanView(value: unknown): PlanView | null {
  if (!isRecord(value)) return null
  const { courseId, measuredLabel, targetPercent, targetGrade, verdict, selfRated } = value
  if (!isText(courseId) || !isText(measuredLabel) || !isNumber(targetPercent) || !isText(targetGrade) || !isText(verdict)) return null
  const plan = Array.isArray(value.plan) ? value.plan.flatMap((p: unknown) => toPlanItem(p) ?? []) : []
  return {
    courseId,
    measuredPercent: numberOrNull(value.measuredPercent),
    measuredLabel,
    selfRated: isRecord(selfRated) && isNumber(selfRated.value) && isText(selfRated.label) ? { value: selfRated.value, label: selfRated.label } : null,
    targetPercent,
    targetGrade,
    grade: textOrNull(value.grade),
    gapPoints: numberOrNull(value.gapPoints),
    verdict,
    selfRatingNote: textOrNull(value.selfRatingNote),
    topics: Array.isArray(value.topics) ? value.topics.flatMap((t: unknown) => toPlanTopic(t) ?? []) : [],
    hoursPerWeek: numberOrNull(value.hoursPerWeek),
    daysLeft: numberOrNull(value.daysLeft),
    plan,
    totalMinutes: isNumber(value.totalMinutes) ? value.totalMinutes : plan.reduce((sum, p) => sum + p.minutes, 0),
  }
}

/** Readiness and the week plan for a course. Rejects with the backend's text; a malformed reply reads as null. */
export async function loadPlan(invoke: Invoke, courseId: string): Promise<PlanView | null> {
  return toPlanView(await invoke("plan_view", { courseId }))
}

export async function loadCourses(invoke: Invoke): Promise<Course[]> {
  const items = await invoke("list_courses")
  if (!Array.isArray(items)) return []
  return items.flatMap((item: unknown) => (isRecord(item) && typeof item.id === "string" && typeof item.title === "string" ? [{ id: item.id, title: item.title }] : []))
}

/** Mirrors run_events.rs UI_EVENTS: what the pane records in the run log about itself. */
export type UiEvent = "chat_pane_error" | "chat_send_stopped" | "chat_send_timeout"

/** Writes a pane event to the run log. Never rejects: a pane that cannot log must still work, so it says so in the console. */
export function logUiEvent(invoke: Invoke, kind: UiEvent, detail: string): void {
  invoke("log_ui_event", { kind, detail }).then(
    () => undefined,
    (error: unknown) => { console.error(`Could not log ${kind} to the run log:`, error) },
  )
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

export function tauriListen(): Listen | null {
  const tauri = (window as { __TAURI__?: { event?: { listen?: Listen } } }).__TAURI__
  return tauri?.event?.listen ?? null
}

import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode, type Ref, type SyntheticEvent } from "react"
import { createPortal } from "react-dom"
import { AgentChat, neutralTheme, type CustomToolRendererProps, type UIMessage } from "@tutorio/agent-ui"
import { errorText, followMessages, followSteps, loadChat, loadCourses, loadGoal, loadPlan, logUiEvent, sendChat, type ChatCard, type ChatMessage, type ChatStep, type ChatView, type Course, type Goal, type Invoke, type Listen, type PlanView, type SessionCard, type StepState } from "./host"
import { PlanCanvas, PlanRef } from "./plan-card"
import { CardRef, CardSummary, GoalHeader, SetupCanvas, confirmSetup, dismissSetup, draftFrom, type SetupDraft, type SetupOutcome } from "./setup-card"
import { DiagnosticCanvas, DiagnosticRef, DiagnosticSummary, advance, checkAndReload, diagnosticOpen, measuringFor, openQuestion, sessionFor, startDiagnostic, type DiagnosticSession } from "./diagnostic-card"
import { SessionCanvas, SessionRef, SessionSummary, openToday, sessionOpen, takesOver } from "./session-card"
import type { Shell } from "./shell"

/** Mirrors chat.rs MAX_MESSAGE_CHARS so the textarea stops where the backend would refuse. */
const MAX_MESSAGE_CHARS = 4000

/**
 * How long the pane waits for a reply before giving the message box back. The backend stops a chat run at 130 s
 * (levels.rs); past this something is stuck, and a greyed-out box with no way out is worse than an early stop.
 */
export const REPLY_TIMEOUT_MS = 180_000
export const STOPPED_NOTICE = "Stopped waiting for this reply. Your message is back in the box; if the reply still arrives it will appear here."
export const TIMED_OUT_NOTICE = "Your study agent took too long to reply. Your message is back in the box: send it again, or try a shorter question."

export interface ColumnState {
  loading: boolean
  messages: ChatMessage[]
  /** The learner's text while its run works; shown as sent before the backend has stored it. */
  pending: string | null
  /** The pending run's steps so far, from the app's live step events (K-003). */
  live: ChatStep[]
  notice: string | null
  error: string | null
}

/** A card rides on its agent message as a tool part, so it sits in the thread where it was proposed (CardPart draws it). */
const CARD_TOOL = "setup_card"
const cardPart = (card: ChatCard) => ({ type: `tool-mcp__tutorio__${CARD_TOOL}`, toolCallId: `card${String(card.id)}`, state: "output-available", input: { cardId: card.id }, output: null })
/** A run's steps ride the same way, ahead of the reply text; StepsPart draws them from context by message key. */
const STEPS_TOOL = "run_steps"
const PENDING_KEY = "pending"
const stepsPart = (key: string) => ({ type: `tool-mcp__tutorio__${STEPS_TOOL}`, toolCallId: `steps-${key}`, state: "output-available", input: { stepsOf: key }, output: null })
const messageKey = (m: ChatMessage) => `m${String(m.id)}`

export function toUIMessages(messages: readonly ChatMessage[], pending: string | null, live: readonly ChatStep[] = []): UIMessage[] {
  const ui: UIMessage[] = messages.map((m) => ({
    id: messageKey(m),
    role: m.role === "agent" ? "assistant" : "user",
    parts: [
      ...(m.steps.length > 0 ? [stepsPart(messageKey(m))] : []),
      { type: "text", text: m.text },
      ...(m.card ? [cardPart(m.card)] : []),
    ],
  }))
  if (pending !== null) {
    ui.push({ id: PENDING_KEY, role: "user", parts: [{ type: "text", text: pending }] })
    if (live.length > 0) ui.push({ id: "pending-steps", role: "assistant", parts: [stepsPart(PENDING_KEY)] })
  }
  return ui
}

const noop = () => undefined
// The pane draws its own composer below the chat (it keeps the draft across a failed send); AgentChat's is switched off.
const NoInput = () => null

function StopIcon() {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false">
      <rect x="7" y="7" width="10" height="10" rx="1.5" fill="currentColor" />
    </svg>
  )
}

function SendIcon() {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false">
      <path d="M12 19V5m-6 6 6-6 6 6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

/** A way to begin, listed under the message box while a conversation is empty. */
export interface Suggestion {
  label: string
  note?: string
  onPick: () => void
}

const GENERAL_COURSES = 3

/** The general conversation starts from the learner's courses; with none yet, from creating one. */
export function homeSuggestions(courses: readonly Course[], onOpenCourse: (courseId: string) => void, onCreateCourse: () => void): Suggestion[] {
  if (courses.length === 0) return [{ label: "Add your first course", onPick: onCreateCourse }]
  return courses.slice(0, GENERAL_COURSES).map((c) => ({ label: c.title, note: "Open course", onPick: () => { onOpenCourse(c.id) } }))
}

/** A course conversation starts from things to ask; what the row says is what gets sent. */
export function courseSuggestions(goal: Goal | null, onAsk: (text: string) => void): Suggestion[] {
  const setUp = goal === null || goal.examDate === null
  const asks = [...(setUp ? ["Help me set up my exam"] : []), "Test me to see where I stand", "What should I study next?"]
  return asks.map((label) => ({ label, onPick: () => { onAsk(label) } }))
}

function Suggestions({ items }: { items: readonly Suggestion[] }) {
  return (
    <ul className="chat-suggestions" aria-label="Ways to start">
      {items.map((s) => (
        <li key={s.label}>
          <button type="button" onClick={s.onPick}><span>{s.label}</span>{s.note ? <span className="chat-suggestion-note">{s.note}</span> : null}</button>
        </li>
      ))}
    </ul>
  )
}

/** The learner's unsent text goes back in the box ahead of anything they typed while they waited. */
export function returnedDraft(sent: string, typed: string): string {
  return typed.trim() === "" ? sent : `${sent}\n\n${typed}`
}

interface ComposerProps {
  draft: string
  pending: boolean
  onDraft: (text: string) => void
  onSend: () => void
  /** Gives up waiting for the reply; shown in place of Send while one is pending. */
  onStop?: (() => void) | undefined
}

function Composer({ draft, pending, onDraft, onSend, onStop }: ComposerProps) {
  const id = useId()
  const box = useRef<HTMLTextAreaElement>(null)
  // Grows with the text up to the CSS max-height, then scrolls.
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    el.style.height = "auto"
    if (el.scrollHeight > 0) el.style.height = `${String(el.scrollHeight)}px`
  }, [draft])
  // Send and Stop replace each other, so the one just clicked goes away; the learner carries on in the box.
  const submit = (event: SyntheticEvent) => {
    event.preventDefault()
    onSend()
    box.current?.focus()
  }
  // Enter sends, Shift+Enter keeps writing; IME composition must not send half a word.
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault()
      onSend()
    }
  }
  return (
    <form className="chat-composer" onSubmit={submit}>
      <label className="chat-sr" htmlFor={id}>Message your study agent</label>
      <textarea
        id={id}
        ref={box}
        rows={1}
        value={draft}
        maxLength={MAX_MESSAGE_CHARS}
        placeholder="Ask anything"
        onChange={(event) => { onDraft(event.target.value) }}
        onKeyDown={onKeyDown}
      />
      {/* Distinct keys: reusing one <button> would turn Stop into a submit button mid-click, and the click's default
          action would then send the returned draft again. */}
      {pending && onStop
        ? (
          <button key="stop" type="button" className="chat-send chat-stop" aria-label="Stop"
            onClick={(event) => { event.preventDefault(); onStop(); box.current?.focus() }}>
            <StopIcon />
          </button>
        )
        : (
          <button key="send" type="submit" className="chat-send" aria-label="Send" disabled={pending || draft.trim() === ""}>
            <SendIcon />
          </button>
        )}
    </form>
  )
}

interface ColumnProps {
  state: ColumnState
  scopeLabel: string
  general?: boolean
  draft: string
  onDraft: (text: string) => void
  onSend: () => void
  onStop?: () => void
  /** Another conversation (or another view) is showing: kept mounted so its reply and typed text are not lost. */
  hidden?: boolean
  /** The course's goal, when the shell gives it no place in the top bar. */
  goal?: ReactNode
  /** The card the learner is working on, at the end of the thread. */
  card?: ReactNode
  /** Its id, so the thread does not also draw a row for it. */
  cardId?: number | null
  /** Changes whenever the card shows something new to look at. */
  cardStage?: string
  /** The plan, beside the thread. */
  panel?: ReactNode
  /** A mock exam: drawn in place of the thread and the message box. */
  takeover?: ReactNode
  suggestions?: readonly Suggestion[]
  onOpenCard?: (cardId: number) => void
  /** plan_view for this course, for the plan card's thread row; null while it loads or in the general conversation. */
  plan?: PlanView | null
  rootRef?: Ref<HTMLDivElement>
}

interface CardThread {
  cards: ReadonlyMap<number, ChatCard>
  scopeLabel: string
  plan: PlanView | null
  /** The card drawn at the end of the thread; its own message shows nothing for it. */
  workingOn: number | null
  onOpen: (cardId: number) => void
}

const CardThreadContext = createContext<CardThread>({ cards: new Map(), scopeLabel: "", plan: null, workingOn: null, onOpen: noop })

/** Steps by message key (`m<id>`, or PENDING_KEY for the run still working). */
const StepsContext = createContext<ReadonlyMap<string, readonly ChatStep[]>>(new Map())

const STEP_STATE: Record<StepState, string> = { running: "Working", done: "Done", failed: "Failed" }
const SUMMARY_STEPS = 3

const lowerFirst = (text: string) => `${text.charAt(0).toLowerCase()}${text.slice(1)}`

/** The finished run in one line: "Read your course, checked your exam date and proposed a setup". */
export function stepsSummary(steps: readonly ChatStep[]): string {
  const titles = [...new Set(steps.map((s) => s.title))].map((t, i) => (i === 0 ? t : lowerFirst(t)))
  const extra = titles.length - SUMMARY_STEPS
  const parts = extra > 0 ? [...titles.slice(0, SUMMARY_STEPS), `${String(extra)} more`] : titles
  const line = parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1) ?? ""}` : (parts[0] ?? "")
  const failed = steps.filter((s) => s.state === "failed").length
  return failed > 0 ? `${line} (${String(failed)} failed)` : line
}

function StepList({ steps, label }: { steps: readonly ChatStep[]; label: string }) {
  return (
    <ol className="chat-steps" aria-label={label}>
      {steps.map((s, i) => (
        // Steps only grow or change state in place, so call order is a stable key.
        <li key={i} data-state={s.state}>
          <span>{s.title}</span>
          {s.detail ? <span className="chat-step-detail">{s.detail}</span> : null}
          <span className={s.state === "failed" ? "chat-step-state" : "chat-sr"}>{STEP_STATE[s.state]}</span>
        </li>
      ))}
    </ol>
  )
}

/** While the run works its steps are listed as they happen; with the reply they fold into one line that opens. */
function StepsPart({ input }: CustomToolRendererProps) {
  const all = useContext(StepsContext)
  const steps = typeof input.stepsOf === "string" ? all.get(input.stepsOf) : undefined
  if (!steps || steps.length === 0) return null
  if (input.stepsOf === PENDING_KEY) return <StepList steps={steps} label="What your study agent is doing" />
  return (
    <details className="chat-steps-done">
      <summary><span>{stepsSummary(steps)}</span></summary>
      <StepList steps={steps} label="What your study agent did" />
    </details>
  )
}

function CardPart({ input }: CustomToolRendererProps) {
  const { cards, scopeLabel, plan, workingOn, onOpen } = useContext(CardThreadContext)
  const card = typeof input.cardId === "number" ? cards.get(input.cardId) : undefined
  if (!card || card.id === workingOn) return null
  if (card.kind === "plan") return <PlanRef view={plan} onOpen={() => { onOpen(card.id) }} />
  if (card.kind === "session") {
    return sessionOpen(card) ? <SessionRef card={card} onOpen={() => { onOpen(card.id) }} /> : <SessionSummary card={card} />
  }
  if (card.kind === "diagnostic") {
    return diagnosticOpen(card) ? <DiagnosticRef card={card} courseTitle={scopeLabel} onOpen={() => { onOpen(card.id) }} /> : <DiagnosticSummary card={card} />
  }
  if (card.state !== "proposed") return <CardSummary card={card} />
  return <CardRef courseTitle={scopeLabel} onOpen={() => { onOpen(card.id) }} />
}

const toolRenderers = { [CARD_TOOL]: CardPart, [STEPS_TOOL]: StepsPart }

const LEAD_PX = 16

/** Scrolls so everything from `start` to the end of the thread shows; when that is too tall, `start` sits at the top. */
function reveal(scroller: HTMLElement, start: Element | null): void {
  const toEnd = scroller.scrollHeight - scroller.clientHeight
  const toStart = start ? scroller.scrollTop + start.getBoundingClientRect().top - scroller.getBoundingClientRect().top - LEAD_PX : toEnd
  scroller.scrollTop = Math.min(toStart, toEnd)
}

/** The newest turn in AgentChat's list (the learner's message and what followed) and the newest message in it. */
function newest(scroller: HTMLElement): { turn: Element | null; item: Element | null } {
  // The list holds one wrapper, whose last child holds the turns.
  const turn = scroller.querySelector(".an-message-list > div")?.lastElementChild?.lastElementChild ?? null
  return { turn, item: turn?.lastElementChild ?? turn }
}

/** One conversation: the thread in a centred column with the message box under it. Stateless so every state renders in tests. */
export function ChatColumn({ state, scopeLabel, general = false, draft, onDraft, onSend, onStop, hidden = false, goal, card, cardId = null, cardStage = "", panel, takeover, suggestions = [], onOpenCard = noop, plan = null, rootRef }: ColumnProps) {
  const pending = state.pending !== null
  const alert = state.error ?? state.notice
  const thread = useMemo<CardThread>(() => ({
    cards: new Map(state.messages.flatMap((m) => (m.card ? [[m.card.id, m.card] as const] : []))),
    scopeLabel,
    plan,
    workingOn: cardId,
    onOpen: onOpenCard,
  }), [state.messages, scopeLabel, plan, cardId, onOpenCard])
  const steps = useMemo(() => new Map<string, readonly ChatStep[]>([
    ...state.messages.flatMap((m) => (m.steps.length > 0 ? [[messageKey(m), m.steps] as const] : [])),
    [PENDING_KEY, state.live],
  ]), [state.messages, state.live])
  const uiMessages = useMemo(() => toUIMessages(state.messages, state.pending, state.live), [state.messages, state.pending, state.live])

  // Follows the conversation like a chat app: to the end when a thread opens, to the learner's message when they send or
  // get their reply, to the new message when a comment lands. Only on growth: a re-read that keeps the count leaves the
  // learner's scroll position alone.
  const bodyRef = useRef<HTMLDivElement>(null)
  const count = state.loading || hidden || takeover ? null : state.messages.length + (pending ? 1 : 0)
  const seen = useRef<number | null>(null)
  const answersLearner = pending || state.messages.at(-2)?.role === "learner"
  useEffect(() => {
    const before = seen.current
    seen.current = count
    const el = bodyRef.current
    if (!el || count === null || (before !== null && count <= before)) return
    const { turn, item } = newest(el)
    reveal(el, before === null ? null : answersLearner ? turn : item)
  }, [count, answersLearner])
  const liveCount = state.live.length
  useEffect(() => {
    if (bodyRef.current && liveCount > 0) reveal(bodyRef.current, newest(bodyRef.current).turn)
  }, [liveCount])
  // The card moved on: a new card or question shows from its top; a marked answer shows its verdict and Next, at the end.
  const cardRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (bodyRef.current && cardStage !== "") reveal(bodyRef.current, cardStage.endsWith(MARKED) ? null : cardRef.current)
  }, [cardStage])

  const empty = !state.loading && state.messages.length === 0 && !pending && !card
  let body: ReactNode = null
  if (state.loading) body = <p className="chat-quiet">Loading your conversation…</p>
  else if (empty) {
    body = (
      <div className="chat-greeting">
        <h2>{general ? "What are we studying today?" : `Let's study ${scopeLabel}`}</h2>
      </div>
    )
  } else if (uiMessages.length > 0) {
    body = (
      <CardThreadContext.Provider value={thread}>
        <StepsContext.Provider value={steps}>
          {/* Always "ready": the wait has its own line below, where screen readers hear it. */}
          <AgentChat messages={uiMessages} onSend={noop} onStop={noop} status="ready" theme={neutralTheme} colorMode="auto" slots={{ InputBar: NoInput }} toolRenderers={toolRenderers} />
        </StepsContext.Provider>
      </CardThreadContext.Provider>
    )
  }
  return (
    <div className="chat-pane" ref={rootRef} hidden={hidden} data-empty={empty || undefined} data-plan={panel ? true : undefined}>
      {takeover ? <div className="chat-takeover">{takeover}</div> : (
        <>
          <section className="chat-column" aria-label={`Conversation: ${scopeLabel}`}>
            {goal}
            <div className="chat-body" ref={bodyRef}>
              {body}
              {/* Always rendered so screen readers hear the change; a reply can take minutes, so the wait is visible too. */}
              <p className={pending ? "chat-pending" : "chat-sr"} role="status">
                {pending ? <><span className="chat-pending-dot" aria-hidden="true" />Your study agent is replying…</> : ""}
              </p>
              {card ? <div className="chat-live-card" ref={cardRef}>{card}</div> : null}
            </div>
            {alert ? <p className="chat-alert" role="alert">{alert}</p> : null}
            <Composer draft={draft} pending={pending} onDraft={onDraft} onSend={onSend} onStop={onStop} />
            {empty && suggestions.length > 0 ? <Suggestions items={suggestions} /> : null}
          </section>
          {panel ? <aside className="chat-panel" aria-label="Your plan">{panel}</aside> : null}
        </>
      )}
    </div>
  )
}

const EMPTY: ColumnState = { loading: true, messages: [], pending: null, live: [], notice: null, error: null }
/** Where chat-pane.css gives the plan the thread's place; keep the two widths the same. */
const PLAN_REPLACES_THREAD = "(max-width: 1019px)"
/** Ends a cardStage whose answer has been marked or saved. */
const MARKED = ":marked"

/** Re-reads this conversation each time an agent comment lands in it; comments for other conversations are ignored. */
export function followThread(listen: Listen, invoke: Invoke, courseId: string | null, onView: (view: ChatView) => void): () => void {
  return followMessages(listen, courseId, () => { loadChat(invoke, courseId).then(onView, noop) })
}

/** The newest plan card that came after the given card (a finished diagnostic's plan), or null. */
export function planAfter(messages: readonly ChatMessage[], cardId: number): number | null {
  const plans = messages.flatMap((m) => (m.card?.kind === "plan" && m.card.id > cardId ? [m.card.id] : []))
  return plans.at(-1) ?? null
}

interface AppProps {
  invoke: Invoke
  /** window.__TAURI__.event.listen; without it the steps still arrive with the reply. */
  listen: Listen | null
  shell: Shell
}

/**
 * Every conversation opened so far, with the one app.js asked for showing. The others stay mounted, so a reply still on
 * its way, a half-typed message and a half-answered question are there when the learner comes back.
 */
export function ChatApp({ invoke, listen, shell }: AppProps) {
  const request = useSyncExternalStore(shell.subscribe, shell.get)
  const [courses, setCourses] = useState<Course[]>([])
  const [opened, setOpened] = useState<readonly (string | null)[]>([request.courseId])
  if (!opened.includes(request.courseId)) setOpened([...opened, request.courseId])
  useEffect(() => {
    loadCourses(invoke).then(setCourses, () => { setCourses([]) })
  }, [invoke, request.shown])
  return opened.map((scope) => (
    <ChatPane key={scope ?? ""} invoke={invoke} listen={listen} scope={scope} active={scope === request.courseId} shown={request.shown} courses={courses}
      header={request.header} onOpenCourse={request.onOpenCourse} onCreateCourse={request.onCreateCourse} />
  ))
}

interface PaneProps extends Omit<AppProps, "shell"> {
  /** The course this conversation is about; null for the general one. Fixed for the life of the pane. */
  scope: string | null
  active: boolean
  shown: number
  courses: readonly Course[]
  header: HTMLElement | null
  onOpenCourse: (courseId: string) => void
  onCreateCourse: () => void
}

function ChatPane({ invoke, listen, scope, active, shown, courses, header, onOpenCourse, onCreateCourse }: PaneProps) {
  const [state, setState] = useState<ColumnState>(EMPTY)
  const [draft, setDraft] = useState("")
  const [goal, setGoal] = useState<Goal | null>(null)
  const [cardDraft, setCardDraft] = useState<{ cardId: number; draft: SetupDraft } | null>(null)
  const [cardBusy, setCardBusy] = useState(false)
  const [cardNotice, setCardNotice] = useState<string | null>(null)
  const [session, setSession] = useState<DiagnosticSession | null>(null)
  const [plan, setPlan] = useState<PlanView | null>(null)
  const [planOpen, setPlanOpen] = useState(false)
  const [planNotice, setPlanNotice] = useState<string | null>(null)
  // The session start_today returned (K-007): opened on request, and drawn from this copy until the thread has it.
  const [started, setStarted] = useState<SessionCard | null>(null)
  // Bumped to read the current question again when the card to resume is the one already on screen.
  const [resumeTry, setResumeTry] = useState(0)
  const rootRef = useRef<HTMLDivElement>(null)

  // The send the pane is waiting on. Stop and the timeout retire it, so its late answer cannot clear a newer send or
  // bring back an alert; it still updates the thread, as the reply was stored.
  const sendSeq = useRef(0)
  // The learner's text while a send is pending, for Stop and the timeout to hand back.
  const pendingText = useRef<string | null>(null)
  const replyTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const clearReplyTimer = () => {
    if (replyTimer.current !== null) clearTimeout(replyTimer.current)
    replyTimer.current = null
  }
  useEffect(() => clearReplyTimer, [])

  // Read when the conversation first opens and each time it is shown again: a guide, a setup or an exam date may have
  // changed in another view. A failed re-read leaves what is drawn.
  const loaded = useRef(false)
  const visit = active ? shown : null
  // Opening a conversation puts the cursor in the message box, as in any chat app. A mock exam has none.
  useEffect(() => {
    if (visit !== null) rootRef.current?.querySelector<HTMLElement>(".chat-composer textarea")?.focus()
  }, [visit])
  useEffect(() => {
    if (visit === null) return
    const seq = sendSeq.current
    if (scope !== null) loadGoal(invoke, scope).then(setGoal, noop)
    loadChat(invoke, scope).then(
      (view) => {
        loaded.current = true
        // A send that began meanwhile brings its own, newer thread. An error from before may no longer hold (a mock
        // that refused a send has ended), and the text it gave back is still in the box.
        if (sendSeq.current === seq) setState((s) => ({ ...s, loading: false, messages: view.messages, error: null }))
      },
      (error: unknown) => { if (!loaded.current) setState((s) => ({ ...s, loading: false, error: errorText(error) })) },
    )
  }, [invoke, scope, visit])

  // Live steps for this conversation's run; rows only show while a send is pending, and the reply carries the final list.
  useEffect(() => {
    if (!listen) return undefined
    return followSteps(listen, scope, (live) => { setState((s) => (s.pending === null ? s : { ...s, live })) })
  }, [listen, scope])

  // An agent comment that lands outside a send (K-005): re-read the thread so its message and card appear.
  useEffect(() => {
    if (!listen) return undefined
    return followThread(listen, invoke, scope, (view) => { setState((s) => ({ ...s, loading: false, messages: view.messages })) })
  }, [listen, invoke, scope])

  const giveUp = useCallback((kind: "chat_send_stopped" | "chat_send_timeout") => {
    const text = pendingText.current
    if (text === null) return
    pendingText.current = null
    sendSeq.current += 1
    clearReplyTimer()
    setDraft((d) => returnedDraft(text, d))
    setState((s) => ({ ...s, pending: null, live: [], notice: kind === "chat_send_stopped" ? STOPPED_NOTICE : TIMED_OUT_NOTICE, error: null }))
    logUiEvent(invoke, kind, "")
  }, [invoke])
  const stop = useCallback(() => { giveUp("chat_send_stopped") }, [giveUp])

  const ask = (text: string) => {
    if (text === "" || pendingText.current !== null) return
    const seq = ++sendSeq.current
    const current = () => sendSeq.current === seq
    pendingText.current = text
    setState((s) => ({ ...s, pending: text, live: [], notice: null, error: null }))
    clearReplyTimer()
    replyTimer.current = setTimeout(() => { if (current()) giveUp("chat_send_timeout") }, REPLY_TIMEOUT_MS)
    sendChat(invoke, scope, text).then(
      (view) => {
        if (current()) {
          clearReplyTimer()
          pendingText.current = null
          setState({ loading: false, messages: view.messages, pending: null, live: [], notice: view.notice, error: null })
        } else {
          setState((s) => (s.pending === null ? { ...s, messages: view.messages } : s))
        }
      },
      (error: unknown) => {
        if (!current()) return
        clearReplyTimer()
        pendingText.current = null
        // Input and storage errors store nothing, so the learner gets their text back to fix or resend.
        setDraft((d) => returnedDraft(text, d))
        setState((s) => ({ ...s, pending: null, live: [], error: errorText(error) }))
      },
    )
  }
  const send = () => {
    const text = draft.trim()
    if (text === "" || pendingText.current !== null) return
    setDraft("")
    ask(text)
  }

  // Readiness for the top bar and the plan: read again whenever a plan card arrives, as each one follows new results.
  const planKey = state.messages.flatMap((m) => (m.card?.kind === "plan" ? [String(m.card.id)] : [])).join(",")
  useEffect(() => {
    if (scope === null || visit === null) return undefined
    let live = true
    loadPlan(invoke, scope).then(
      (view) => { if (live) { setPlan(view); setPlanNotice(null) } },
      (error: unknown) => { if (live) { setPlan(null); setPlanNotice(errorText(error)) } },
    )
    return () => { live = false }
  }, [invoke, scope, planKey, visit])

  const scopeLabel = scope === null ? "General" : (courses.find((c) => c.id === scope)?.title ?? goal?.title ?? "this course")
  const cards = [...state.messages].reverse().flatMap((m) => (m.card ? [m.card] : []))
  // The card being worked on: the session the learner opened, else the newest card that still needs them (a proposal, a
  // question set under way, or the one whose results they are looking at).
  const startedCard = started === null ? undefined : (cards.find((c) => c.id === started.id) ?? started)
  const working = (startedCard?.state === "dismissed" ? undefined : startedCard) ?? cards.find((c) =>
    c.state === "proposed" || ((c.kind === "diagnostic" || c.kind === "session") && c.state === "confirmed" && (c.payload.status === "active" || session?.cardId === c.id))) ?? null
  const setupDraft = working?.kind === "setup" ? (cardDraft?.cardId === working.id ? cardDraft.draft : draftFrom(working.payload)) : null
  const runCard = <O extends { ok: boolean }>(run: Promise<O>, apply: (outcome: O) => void) => {
    setCardBusy(true)
    setCardNotice(null)
    void run.then((outcome) => {
      setCardBusy(false)
      apply(outcome)
    })
  }
  const settleCard = (run: Promise<SetupOutcome>) => {
    runCard(run, (outcome) => {
      if (!outcome.ok) { setCardNotice(outcome.notice); return }
      setState((s) => ({ ...s, messages: outcome.result.messages }))
      if (outcome.result.goal) setGoal(outcome.result.goal)
    })
  }
  // A question set already under way when the conversation opens: fetch the question to answer now.
  const resumeId = (working?.kind === "diagnostic" || working?.kind === "session") && working.state === "confirmed" && working.payload.status === "active" && session?.cardId !== working.id ? working.id : null
  useEffect(() => {
    if (resumeId === null) return undefined
    let live = true
    void openQuestion(invoke, resumeId).then((outcome) => {
      if (!live) return
      if (!outcome.ok) { setCardNotice(outcome.notice); return }
      setSession(sessionFor(resumeId, outcome.question))
      // Finished elsewhere: only the thread's copy of the card has the results.
      if (outcome.question === null) {
        loadChat(invoke, scope).then(
          (view) => { setState((s) => ({ ...s, messages: view.messages })) },
          (error: unknown) => { setCardNotice(errorText(error)) },
        )
      }
    })
    return () => { live = false }
  }, [invoke, scope, resumeId, resumeTry])
  // The thread's copy of a card after an answer, so its row says how many are answered.
  const showThread = (messages: ChatMessage[]) => { setState((s) => ({ ...s, messages })) }
  const reloadThread = (then: (view: ChatView) => void = noop) => {
    loadChat(invoke, scope).then(
      (view) => {
        setState((s) => ({ ...s, messages: view.messages }))
        then(view)
      },
      (error: unknown) => { setCardNotice(errorText(error)) },
    )
  }
  const messages = state.messages
  // What had focus when the plan opened: a row in the thread or the goal button.
  const planOpener = useRef<Element | null>(null)
  const showPlan = useCallback(() => {
    planOpener.current = document.activeElement
    setPlanOpen(true)
  }, [])
  const openCard = useCallback((cardId: number) => {
    const picked = messages.find((m) => m.card?.id === cardId)?.card
    if (picked?.kind === "plan") {
      showPlan()
      return
    }
    // A session row opens that session, even when a newer card also waits.
    setStarted(picked?.kind === "session" ? picked : null)
  }, [messages, showPlan])
  // The panel opens on request only, so its title takes focus; on Close, focus goes back to whatever opened it, or to the
  // goal button when that is gone.
  const planWasOpen = useRef(false)
  useEffect(() => {
    if (planOpen) rootRef.current?.querySelector<HTMLElement>(".chat-panel [data-card-title]")?.focus()
    else if (planWasOpen.current && document.activeElement === document.body) {
      const opener = planOpener.current
      const back = opener instanceof HTMLElement && opener !== document.body && opener.isConnected ? opener : (header ?? rootRef.current)?.querySelector<HTMLElement>(".chat-goal")
      back?.focus()
    }
    planWasOpen.current = planOpen
  }, [planOpen, header])

  const live = working && session?.cardId === working.id ? session : null
  const stage = working === null ? "" : `${String(working.id)}:${working.state}:${String(live?.question?.index ?? (live?.finished ? "done" : ""))}${live?.feedback ? MARKED : ""}`
  // Confirm, Dismiss, Close and Next go away with the step they finish. Focus then moves to what replaced it, the card's
  // new title or else the message box, so a keyboard learner is not sent back to the top of the page.
  const cardShown = working !== null
  const lastStage = useRef(stage)
  useEffect(() => {
    if (lastStage.current === stage) return
    lastStage.current = stage
    if (!active || document.activeElement !== document.body) return
    const root = rootRef.current
    const target = (cardShown ? root?.querySelector<HTMLElement>(":is(.chat-live-card, .chat-takeover) [data-card-title]") : null) ?? root?.querySelector<HTMLElement>(".chat-composer textarea")
    target?.focus({ preventScroll: true })
  }, [stage, active, cardShown])
  const startQuestions = (cardId: number) => {
    runCard(startDiagnostic(invoke, cardId), (outcome) => {
      if (!outcome.ok) { setCardNotice(outcome.notice); return }
      setState((s) => ({ ...s, messages: outcome.result.messages }))
      setSession(sessionFor(cardId, outcome.question))
      if (outcome.question === null) reloadThread()
    })
  }
  const check = () => {
    if (!session || cardBusy) return
    runCard(checkAndReload(invoke, session, scope), (outcome) => {
      if (!outcome.ok) setCardNotice(outcome.notice)
      if (outcome.session) setSession(outcome.session)
      if (outcome.messages) showThread(outcome.messages)
    })
  }
  // Asking for the question after the deadline is what closes a mock: the backend marks the saved answers and has none left.
  const timeUp = (cardId: number) => {
    void openQuestion(invoke, cardId).then((outcome) => {
      if (!outcome.ok) { setCardNotice(outcome.notice); return }
      if (outcome.question !== null) return
      setSession(sessionFor(cardId, null))
      reloadThread()
    })
  }
  const answer = (text: string) => { setSession((s) => (s ? { ...s, answer: text } : s)) }
  let card: ReactNode = null
  if (working?.kind === "setup" && setupDraft) {
    card = (
      <SetupCanvas card={working} courseTitle={scopeLabel} draft={setupDraft} busy={cardBusy} notice={cardNotice}
        examFromCourse={goal !== null && goal.examDate !== null && goal.examDate === working.payload.examDate}
        onDraft={(next) => { setCardDraft({ cardId: working.id, draft: next }) }}
        onConfirm={() => { settleCard(confirmSetup(invoke, working.id, setupDraft)) }}
        onDismiss={() => { settleCard(dismissSetup(invoke, working.id)) }} />
    )
  } else if (working?.kind === "diagnostic") {
    card = (
      <DiagnosticCanvas card={working} courseTitle={scopeLabel} session={session} busy={cardBusy} notice={cardNotice}
        onStart={() => { startQuestions(working.id) }}
        onDismiss={() => { settleCard(dismissSetup(invoke, working.id)) }}
        onAnswer={answer}
        onCheck={check}
        onNext={() => {
          if (!session) return
          const next = advance(session)
          setSession(next)
          setCardNotice(null)
          // The last answer completed the card on the backend; re-read it for the results and the thread's summary.
          // A finished diagnostic adds a plan card: See results then opens the plan beside the score. With no room beside it
          // the plan would hide the score, so there the learner opens it from its row.
          if (next.finished) reloadThread((view) => { if (planAfter(view.messages, working.id) !== null && !window.matchMedia(PLAN_REPLACES_THREAD).matches) showPlan() })
        }}
        onClose={() => { setSession(null) }} />
    )
  } else if (working?.kind === "session") {
    card = (
      <SessionCanvas card={working} session={session} busy={cardBusy} notice={cardNotice}
        onStart={() => { startQuestions(working.id) }}
        onDismiss={() => { settleCard(dismissSetup(invoke, working.id)) }}
        onAnswer={answer}
        onCheck={check}
        onNext={() => {
          if (!session) return
          const next = advance(session)
          setSession(next)
          setCardNotice(null)
          if (next.finished) reloadThread()
        }}
        onTimeUp={() => { timeUp(working.id) }}
        onClose={() => { setSession(null); setStarted(null) }} />
    )
  }
  const takeover = working?.kind === "session" && takesOver(working) ? card : null
  const panel = planOpen && scope !== null ? (
    <PlanCanvas view={plan} notice={planNotice} busy={cardBusy}
      onClose={() => { setPlanOpen(false) }}
      onStartToday={() => {
        setPlanNotice(null)
        runCard(openToday(invoke, scope), (outcome) => {
          if (!outcome.ok) { setPlanNotice(outcome.notice); return }
          setPlanOpen(false)
          setSession(null)
          setStarted(outcome.card)
          setResumeTry((n) => n + 1)
          reloadThread()
        })
      }} />
  ) : null
  const measuring = working?.kind === "diagnostic" ? measuringFor(working, session) : null
  const goalButton = goal && scope !== null && !takeover
    ? <GoalHeader goal={goal} today={new Date()} measuring={measuring} measuredPercent={plan?.measuredPercent ?? null} open={planOpen} onToggle={() => { if (planOpen) setPlanOpen(false); else showPlan() }} />
    : null
  const suggestions = scope === null ? homeSuggestions(courses, onOpenCourse, onCreateCourse) : courseSuggestions(goal, ask)
  return (
    <>
      {header && active && goalButton ? createPortal(goalButton, header) : null}
      <ChatColumn rootRef={rootRef} hidden={!active} state={state} scopeLabel={scopeLabel} general={scope === null} draft={draft} onDraft={setDraft} onSend={send} onStop={stop}
        goal={header ? null : goalButton} card={takeover ? null : card} cardId={working?.id ?? null} cardStage={stage} panel={panel} takeover={takeover} suggestions={suggestions} onOpenCard={openCard} plan={plan} />
    </>
  )
}

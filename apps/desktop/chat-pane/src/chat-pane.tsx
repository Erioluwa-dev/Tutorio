import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState, type SyntheticEvent, type KeyboardEvent, type ReactNode } from "react"
import { AgentChat, neutralTheme, type CustomToolRendererProps, type UIMessage } from "@tutorio/agent-ui"
import { StudentStep, type StudentStepStatus } from "@tutorio/agent-ui/tutorio"
import { errorText, followMessages, followSteps, loadChat, loadCourses, loadGoal, loadPlan, logUiEvent, sendChat, type ChatCard, type ChatMessage, type SessionCard, type ChatStep, type ChatView, type Course, type Goal, type Invoke, type Listen, type PlanView, type StepState } from "./host"
import { PlanCanvas, PlanRef, readinessText } from "./plan-card"
import { CANVAS_TITLE_ID, CardRef, CardSummary, GoalHeader, SetupCanvas, confirmSetup, dismissSetup, draftFrom, type SetupDraft, type SetupOutcome } from "./setup-card"
import { DiagnosticCanvas, DiagnosticRef, DiagnosticSummary, advance, checkAndReload, diagnosticOpen, measuringFor, openQuestion, sessionFor, startDiagnostic, type DiagnosticSession } from "./diagnostic-card"
import { SessionCanvas, SessionRef, SessionSummary, isTimeUp, openToday, sessionOpen } from "./session-card"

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

/** main.tsx fires this when app.js shows Chat again, so a course created meanwhile appears in the picker. */
export const CHAT_SHOWN = "tutorio:chat-shown"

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

function Greeting({ scopeLabel, general }: { scopeLabel: string; general: boolean }) {
  return (
    <div className="chat-greeting">
      <span className="chat-avatar" aria-hidden="true">T</span>
      <div>
        <p className="chat-greeting-title">Hi, I'm your study agent.</p>
        <p>
          {general
            ? "This is your general conversation. Ask about studying, planning your week, or anything you're stuck on. Pick a course above to talk about one course."
            : `Ask me anything about ${scopeLabel}: a topic you're stuck on, what to revise next, or how a question works.`}
        </p>
      </div>
    </div>
  )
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
  const submit = (event: SyntheticEvent) => {
    event.preventDefault()
    onSend()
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
        rows={2}
        value={draft}
        maxLength={MAX_MESSAGE_CHARS}
        placeholder="Ask your study agent"
        disabled={pending}
        onChange={(event) => { onDraft(event.target.value) }}
        onKeyDown={onKeyDown}
      />
      {/* Distinct keys: reusing one <button> would turn Stop into a submit button mid-click, and the click's default
          action would then send the returned draft again. */}
      {pending && onStop
        ? (
          <button key="stop" type="button" className="chat-send chat-stop" aria-label="Stop"
            onClick={(event) => { event.preventDefault(); onStop() }}>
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
  picker?: ReactNode
  /** The goal header, pinned above chat and canvas. */
  goal?: ReactNode
  /** What the canvas shows; empty when nothing is open. */
  canvas?: ReactNode
  /** Narrow windows: the canvas is a bottom sheet, so the chat keeps room for its minimised header. */
  sheet?: boolean
  onOpenCard?: (cardId: number) => void
  /** plan_view for this course, for the plan card's thread row; null while it loads or in the general conversation. */
  plan?: PlanView | null
}

interface CardThread {
  cards: ReadonlyMap<number, ChatCard>
  scopeLabel: string
  plan: PlanView | null
  onOpen: (cardId: number) => void
}

const CardThreadContext = createContext<CardThread>({ cards: new Map(), scopeLabel: "", plan: null, onOpen: noop })

/** Steps by message key (`m<id>`, or PENDING_KEY for the run still working). */
const StepsContext = createContext<ReadonlyMap<string, readonly ChatStep[]>>(new Map())

const STEPS_LEAD_PX = 72

const STEP_STATUS: Record<StepState, StudentStepStatus> = { running: "streaming", done: "success", failed: "error" }

function TickIcon() {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="m5 12 5 5 9-10" />
    </svg>
  )
}

function StepsPart({ input }: CustomToolRendererProps) {
  const all = useContext(StepsContext)
  const steps = typeof input.stepsOf === "string" ? all.get(input.stepsOf) : undefined
  if (!steps || steps.length === 0) return null
  return (
    <ol className="chat-steps" aria-label={input.stepsOf === PENDING_KEY ? "What your study agent is doing" : "What your study agent did"}>
      {steps.map((s, i) => (
        // Steps only grow or change state in place, so call order is a stable key.
        <li key={i}><StudentStep icon={<TickIcon />} title={s.title} detail={s.detail} status={STEP_STATUS[s.state]} /></li>
      ))}
    </ol>
  )
}

function CardPart({ input }: CustomToolRendererProps) {
  const { cards, scopeLabel, plan, onOpen } = useContext(CardThreadContext)
  const card = typeof input.cardId === "number" ? cards.get(input.cardId) : undefined
  if (!card) return null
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

/** The newest message element in AgentChat's list: the last child of the last turn. */
function newestItem(body: HTMLElement): Element | null {
  const turns = body.querySelector(".an-message-list > div")?.lastElementChild
  return turns?.lastElementChild?.lastElementChild ?? null
}

/** The chat column and the canvas beside it. Stateless so every state renders in tests. */
export function ChatColumn({ state, scopeLabel, general = false, draft, onDraft, onSend, onStop, picker, goal, canvas, sheet = false, onOpenCard = noop, plan = null }: ColumnProps) {
  const pending = state.pending !== null
  const alert = state.error ?? state.notice
  const thread = useMemo<CardThread>(() => ({
    cards: new Map(state.messages.flatMap((m) => (m.card ? [[m.card.id, m.card] as const] : []))),
    scopeLabel,
    plan,
    onOpen: onOpenCard,
  }), [state.messages, scopeLabel, plan, onOpenCard])
  const steps = useMemo(() => new Map<string, readonly ChatStep[]>([
    ...state.messages.flatMap((m) => (m.steps.length > 0 ? [[messageKey(m), m.steps] as const] : [])),
    [PENDING_KEY, state.live],
  ]), [state.messages, state.live])
  // .chat-body is the scroller (AgentChat's list grows inside it and pads the last turn to full height), so bring the
  // newest step rows up under the learner's message; the reply then follows below them. A thread without steps is left as is.
  const bodyRef = useRef<HTMLDivElement>(null)
  const newestHasSteps = state.pending !== null ? state.live.length > 0 : (state.messages.at(-1)?.steps.length ?? 0) > 0
  useEffect(() => {
    const el = bodyRef.current
    const rows = el && newestHasSteps ? Array.from(el.querySelectorAll(".chat-steps")).at(-1) : undefined
    if (!el || !rows) return
    const offset = rows.getBoundingClientRect().top - el.getBoundingClientRect().top
    // Room for the learner's message bubble above the rows.
    el.scrollTop += offset - STEPS_LEAD_PX
    // If the reply's end (often its card row) still sits under the composer, go further, but never so far that the
    // step rows leave the top.
    const end = newestItem(el)
    if (!end) return
    const view = el.getBoundingClientRect()
    const below = end.getBoundingClientRect().bottom - view.bottom
    const room = rows.getBoundingClientRect().top - view.top
    if (below > 0 && room > 0) el.scrollTop += Math.min(below, room)
  }, [state.messages, state.live, state.pending, newestHasSteps])
  // Any other new item (a card row such as a started session, a plain reply) is brought into view above the composer.
  // Not scrollHeight: the last turn's padding runs far below it. Only on growth: re-reads that keep the count leave the
  // learner's scroll position alone.
  const itemCount = state.messages.length + (pending ? 1 : 0)
  const seenCount = useRef(itemCount)
  useEffect(() => {
    const grew = itemCount > seenCount.current
    seenCount.current = itemCount
    const el = bodyRef.current
    if (!el || !grew || newestHasSteps) return
    const item = newestItem(el)
    if (!item) return
    const box = item.getBoundingClientRect()
    const view = el.getBoundingClientRect()
    if (box.top >= view.top && box.bottom <= view.bottom) return
    // Bottom-align a short item; a tall one shows from its top.
    el.scrollTop += box.height > view.height ? box.top - view.top : box.bottom - view.bottom
  }, [itemCount, newestHasSteps])
  let body: ReactNode
  if (state.loading) body = <p className="chat-quiet">Loading your conversation…</p>
  else if (state.messages.length === 0 && !pending) body = <Greeting scopeLabel={scopeLabel} general={general} />
  else body = (
    <CardThreadContext.Provider value={thread}>
      <StepsContext.Provider value={steps}>
        <AgentChat messages={toUIMessages(state.messages, state.pending, state.live)} onSend={noop} onStop={noop} status={pending ? "submitted" : "ready"} theme={neutralTheme} colorMode="auto" slots={{ InputBar: NoInput }} toolRenderers={toolRenderers} />
      </StepsContext.Provider>
    </CardThreadContext.Provider>
  )
  return (
    <div className="chat-pane" data-goal={goal ? true : undefined} data-sheet={sheet || undefined}>
      {goal}
      <section className="chat-column" aria-label={`Conversation: ${scopeLabel}`}>
        {picker ? <header className="chat-head">{picker}</header> : null}
        <div className="chat-body" ref={bodyRef}>{body}</div>
        {alert ? <p className="chat-alert" role="alert">{alert}</p> : null}
        {/* Always rendered so screen readers hear the change; a reply can take minutes, so the wait is visible too. */}
        <p className={pending ? "chat-pending" : "chat-sr"} role="status">
          {pending ? <><span className="chat-pending-dot" aria-hidden="true" />Your study agent is replying…</> : ""}
        </p>
        <Composer draft={draft} pending={pending} onDraft={onDraft} onSend={onSend} onStop={onStop} />
      </section>
      {canvas
        ? <div className="chat-canvas" data-slot="canvas" data-open="">{canvas}</div>
        : <div className="chat-canvas" data-slot="canvas" aria-hidden="true" />}
    </div>
  )
}

const EMPTY: ColumnState = { loading: true, messages: [], pending: null, live: [], notice: null, error: null }

/** Re-reads this conversation each time an agent comment lands in it; comments for other conversations are ignored. */
export function followThread(listen: Listen, invoke: Invoke, courseId: string | null, onView: (view: ChatView) => void): () => void {
  return followMessages(listen, courseId, () => { loadChat(invoke, courseId).then(onView, noop) })
}

/** The newest plan card that came after the given card (a finished diagnostic's plan), or null. */
export function planAfter(messages: readonly ChatMessage[], cardId: number): number | null {
  const plans = messages.flatMap((m) => (m.card?.kind === "plan" && m.card.id > cardId ? [m.card.id] : []))
  return plans.at(-1) ?? null
}

/** `listen` is window.__TAURI__.event.listen; without it the steps still arrive with the reply. */
export function ChatPane({ invoke, listen = null }: { invoke: Invoke; listen?: Listen | null }) {
  const pickerId = useId()
  const [courses, setCourses] = useState<Course[]>([])
  const [scope, setScope] = useState<string | null>(null)
  const [state, setState] = useState<ColumnState>(EMPTY)
  const [draft, setDraft] = useState("")
  // A reply or load that lands after the learner switched conversation must not be drawn into the new one.
  const scopeRef = useRef<string | null>(null)
  const [goal, setGoal] = useState<Goal | null>(null)
  const [cardDraft, setCardDraft] = useState<{ cardId: number; draft: SetupDraft } | null>(null)
  const [cardBusy, setCardBusy] = useState(false)
  const [cardNotice, setCardNotice] = useState<string | null>(null)
  const [collapsed, setCollapsed] = useState(false)
  const [session, setSession] = useState<DiagnosticSession | null>(null)
  const [plan, setPlan] = useState<PlanView | null>(null)
  // The plan card the learner opened; plan cards are only shown, so the canvas holds one only on request.
  const [openPlan, setOpenPlan] = useState<number | null>(null)
  // The session start_today returned (K-007): opened on request, and drawn from this copy until the thread has it.
  const [started, setStarted] = useState<SessionCard | null>(null)

  useEffect(() => {
    const refresh = () => { loadCourses(invoke).then(setCourses, () => { setCourses([]) }) }
    refresh()
    window.addEventListener(CHAT_SHOWN, refresh)
    return () => { window.removeEventListener(CHAT_SHOWN, refresh) }
  }, [invoke])

  useEffect(() => {
    scopeRef.current = scope
    setState(EMPTY)
    setGoal(null)
    setCardNotice(null)
    setCardBusy(false)
    setSession(null)
    setPlan(null)
    setOpenPlan(null)
    setStarted(null)
    if (scope !== null) loadGoal(invoke, scope).then((g) => { if (scopeRef.current === scope) setGoal(g) }, () => { setGoal(null) })
    loadChat(invoke, scope).then(
      (view) => { if (scopeRef.current === scope) setState({ ...EMPTY, loading: false, messages: view.messages }) },
      (error: unknown) => { if (scopeRef.current === scope) setState({ ...EMPTY, loading: false, error: errorText(error) }) },
    )
  }, [invoke, scope])

  // Live steps for this conversation's run; rows only show while a send is pending, and the reply carries the final list.
  useEffect(() => {
    if (!listen) return undefined
    return followSteps(listen, scope, (live) => { setState((s) => (s.pending === null ? s : { ...s, live })) })
  }, [listen, scope])

  // An agent comment that lands outside a send (K-005): re-read the thread so its message and card appear.
  useEffect(() => {
    if (!listen) return undefined
    const forScope = scope
    return followThread(listen, invoke, scope, (view) => {
      if (scopeRef.current === forScope) setState((s) => ({ ...s, loading: false, messages: view.messages }))
    })
  }, [listen, invoke, scope])

  // The send the pane is waiting on. Stop, the timeout and a change of conversation retire it, so its late answer
  // cannot clear a newer send or bring back an alert; it still updates the thread, as the reply was stored.
  const sendSeq = useRef(0)
  // The learner's text while a send is pending, for Stop and the timeout to hand back.
  const pendingText = useRef<string | null>(null)
  const replyTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const clearReplyTimer = () => {
    if (replyTimer.current !== null) clearTimeout(replyTimer.current)
    replyTimer.current = null
  }
  useEffect(() => clearReplyTimer, [])
  useEffect(() => {
    sendSeq.current += 1
    pendingText.current = null
    clearReplyTimer()
  }, [scope])

  const giveUp = useCallback((kind: "chat_send_stopped" | "chat_send_timeout") => {
    const text = pendingText.current
    if (text === null) return
    pendingText.current = null
    sendSeq.current += 1
    clearReplyTimer()
    setDraft((d) => (d.trim() === "" ? text : d))
    setState((s) => ({ ...s, pending: null, live: [], notice: kind === "chat_send_stopped" ? STOPPED_NOTICE : TIMED_OUT_NOTICE, error: null }))
    logUiEvent(invoke, kind, "")
  }, [invoke])
  const stop = useCallback(() => { giveUp("chat_send_stopped") }, [giveUp])

  const send = useCallback(() => {
    const text = draft.trim()
    if (text === "" || state.pending !== null) return
    const sentFor = scope
    const seq = ++sendSeq.current
    const current = () => sendSeq.current === seq && scopeRef.current === sentFor
    setDraft("")
    pendingText.current = text
    setState((s) => ({ ...s, pending: text, live: [], notice: null, error: null }))
    clearReplyTimer()
    replyTimer.current = setTimeout(() => { if (current()) giveUp("chat_send_timeout") }, REPLY_TIMEOUT_MS)
    sendChat(invoke, sentFor, text).then(
      (view) => {
        if (current()) {
          clearReplyTimer()
          pendingText.current = null
          setState({ loading: false, messages: view.messages, pending: null, live: [], notice: view.notice, error: null })
        } else if (scopeRef.current === sentFor) {
          setState((s) => (s.pending === null ? { ...s, messages: view.messages } : s))
        }
      },
      (error: unknown) => {
        if (!current()) return
        clearReplyTimer()
        pendingText.current = null
        // Input and storage errors store nothing, so the learner gets their text back to fix or resend.
        setDraft(text)
        setState((s) => ({ ...s, pending: null, live: [], error: errorText(error) }))
      },
    )
  }, [draft, giveUp, invoke, scope, state.pending])

  const scopeLabel = courses.find((c) => c.id === scope)?.title ?? "General"
  const picker = (
    <div className="chat-picker">
      <label htmlFor={pickerId}>Conversation</label>
      <select id={pickerId} value={scope ?? ""} disabled={state.pending !== null} onChange={(event) => { setScope(event.target.value === "" ? null : event.target.value) }}>
        <option value="">General</option>
        {courses.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
      </select>
    </div>
  )
  // Readiness for the header and the plan card: read again whenever a plan card arrives, as each one follows new results.
  const planKey = state.messages.flatMap((m) => (m.card?.kind === "plan" ? [String(m.card.id)] : [])).join(",")
  useEffect(() => {
    if (scope === null) return undefined
    let live = true
    loadPlan(invoke, scope).then((view) => { if (live) setPlan(view) }, () => { if (live) setPlan(null) })
    return () => { live = false }
  }, [invoke, scope, planKey])
  const cards = [...state.messages].reverse().flatMap((m) => (m.card ? [m.card] : []))
  // The canvas holds the plan card the learner opened, else the newest card that still needs the learner: a proposal, a
  // diagnostic under way, or the one whose results they are looking at.
  const opened = openPlan === null ? undefined : cards.find((c) => c.kind === "plan" && c.id === openPlan)
  const startedCard = started === null ? undefined : (cards.find((c) => c.id === started.id) ?? started)
  const active = opened ?? startedCard ?? cards.find((c) =>
    c.state === "proposed" || ((c.kind === "diagnostic" || c.kind === "session") && c.state === "confirmed" && (c.payload.status === "active" || session?.cardId === c.id))) ?? null
  const setupDraft = active?.kind === "setup" ? (cardDraft?.cardId === active.id ? cardDraft.draft : draftFrom(active.payload)) : null
  const runCard = <O extends { ok: boolean }>(run: Promise<O>, apply: (outcome: O) => void) => {
    const sentFor = scope
    setCardBusy(true)
    setCardNotice(null)
    void run.then((outcome) => {
      if (scopeRef.current !== sentFor) return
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
  // A diagnostic already under way when the pane opens: fetch the question to answer now.
  const resumeId = (active?.kind === "diagnostic" || active?.kind === "session") && active.state === "confirmed" && active.payload.status === "active" && session?.cardId !== active.id ? active.id : null
  useEffect(() => {
    if (resumeId === null) return undefined
    let live = true
    void openQuestion(invoke, resumeId).then((outcome) => {
      if (!live) return
      if (outcome.ok) setSession(sessionFor(resumeId, outcome.question))
      else setCardNotice(outcome.notice)
    })
    return () => { live = false }
  }, [invoke, resumeId])
  // The thread's copy of a card after an answer, so its row says how many are answered.
  const showThread = (messages: ChatMessage[]) => { setState((s) => ({ ...s, messages })) }
  const reloadThread = (then: (view: ChatView) => void = noop) => {
    const forScope = scope
    loadChat(invoke, forScope).then(
      (view) => {
        if (scopeRef.current !== forScope) return
        setState((s) => ({ ...s, messages: view.messages }))
        then(view)
      },
      (error: unknown) => { if (scopeRef.current === forScope) setCardNotice(errorText(error)) },
    )
  }
  const messages = state.messages
  const openCard = useCallback((cardId: number) => {
    const plans = messages.some((m) => m.card?.kind === "plan" && m.card.id === cardId)
    setOpenPlan(plans ? cardId : null)
    // A session row opens that session, even when a newer card also waits.
    const picked = messages.find((m) => m.card?.kind === "session" && m.card.id === cardId)?.card
    setStarted(picked?.kind === "session" ? picked : null)
    setCollapsed(false)
    document.getElementById(CANVAS_TITLE_ID)?.focus()
  }, [messages])
  // A plan opened from the thread replaces what the canvas held, so its title takes focus once drawn.
  useEffect(() => {
    if (openPlan !== null) document.getElementById(CANVAS_TITLE_ID)?.focus()
  }, [openPlan])
  let canvas: ReactNode = null
  if (active?.kind === "plan") {
    canvas = (
      <PlanCanvas card={active} view={plan} notice={cardNotice}
        onClose={() => { setOpenPlan(null) }}
        busy={cardBusy}
        onStartToday={scope === null ? undefined : () => {
          runCard(openToday(invoke, scope), (outcome) => {
            if (!outcome.ok) { setCardNotice(outcome.notice); return }
            setOpenPlan(null)
            setSession(null)
            setStarted(outcome.card)
            reloadThread()
          })
        }}
        collapsed={collapsed} onToggle={() => { setCollapsed((c) => !c) }} />
    )
  } else if (active?.kind === "setup" && setupDraft) {
    canvas = (
      <SetupCanvas card={active} courseTitle={scopeLabel} draft={setupDraft} busy={cardBusy} notice={cardNotice}
        examFromCourse={goal !== null && goal.examDate !== null && goal.examDate === active.payload.examDate}
        onDraft={(next) => { setCardDraft({ cardId: active.id, draft: next }) }}
        onConfirm={() => { settleCard(confirmSetup(invoke, active.id, setupDraft)) }}
        onDismiss={() => { settleCard(dismissSetup(invoke, active.id)) }}
        collapsed={collapsed} onToggle={() => { setCollapsed((c) => !c) }} />
    )
  } else if (active?.kind === "diagnostic") {
    canvas = (
      <DiagnosticCanvas card={active} courseTitle={scopeLabel} session={session} busy={cardBusy} notice={cardNotice}
        onStart={() => {
          runCard(startDiagnostic(invoke, active.id), (outcome) => {
            if (!outcome.ok) { setCardNotice(outcome.notice); return }
            setState((s) => ({ ...s, messages: outcome.result.messages }))
            setSession(sessionFor(active.id, outcome.question))
          })
        }}
        onDismiss={() => { settleCard(dismissSetup(invoke, active.id)) }}
        onAnswer={(answer) => { setSession((s) => (s ? { ...s, answer } : s)) }}
        onCheck={() => {
          if (!session || cardBusy) return
          runCard(checkAndReload(invoke, session, scope), (outcome) => {
            if (!outcome.ok) { setCardNotice(outcome.notice); return }
            setSession(outcome.session)
            if (outcome.messages) showThread(outcome.messages)
          })
        }}
        onNext={() => {
          if (!session) return
          const next = advance(session)
          setSession(next)
          setCardNotice(null)
          // The last answer completed the card on the backend; re-read it for the results and the thread's summary.
          // A finished diagnostic adds a plan card: See results then opens that instead of the bare score.
          if (next.finished) {
            const diagnosticId = active.id
            reloadThread((view) => {
              const planId = planAfter(view.messages, diagnosticId)
              if (planId === null) return
              setOpenPlan(planId)
              setSession(null)
            })
          }
        }}
        onClose={() => { setSession(null) }}
        collapsed={collapsed} onToggle={() => { setCollapsed((c) => !c) }} />
    )
  } else if (active?.kind === "session") {
    canvas = (
      <SessionCanvas card={active} session={session} busy={cardBusy} notice={cardNotice}
        onStart={() => {
          runCard(startDiagnostic(invoke, active.id), (outcome) => {
            if (!outcome.ok) { setCardNotice(outcome.notice); return }
            setState((s) => ({ ...s, messages: outcome.result.messages }))
            setSession(sessionFor(active.id, outcome.question))
          })
        }}
        onDismiss={() => { settleCard(dismissSetup(invoke, active.id)) }}
        onAnswer={(answer) => { setSession((s) => (s ? { ...s, answer } : s)) }}
        onCheck={() => {
          if (!session || cardBusy) return
          runCard(checkAndReload(invoke, session, scope), (outcome) => {
            if (outcome.ok) {
              setSession(outcome.session)
              if (outcome.messages) showThread(outcome.messages)
              return
            }
            setCardNotice(outcome.notice)
            // The mock's deadline passed: the backend has marked it, so re-read the card and show the results.
            if (isTimeUp(outcome.notice)) {
              setSession((s) => (s ? { ...s, feedback: null, finished: true } : s))
              reloadThread()
            }
          })
        }}
        onNext={() => {
          if (!session) return
          const next = advance(session)
          setSession(next)
          setCardNotice(null)
          if (next.finished) reloadThread()
        }}
        onClose={() => { setSession(null); setStarted(null) }}
        collapsed={collapsed} onToggle={() => { setCollapsed((c) => !c) }} />
    )
  }
  const measuring = active?.kind === "diagnostic" ? measuringFor(active, session) : null
  const header = goal && scope !== null ? <GoalHeader goal={goal} today={new Date()} measuring={measuring} readiness={readinessText(plan)} measuredPercent={plan?.measuredPercent ?? null} /> : null
  return <ChatColumn state={state} scopeLabel={scopeLabel} general={scope === null} draft={draft} onDraft={setDraft} onSend={send} onStop={stop} picker={picker}
    goal={header} canvas={canvas} sheet={canvas !== null} onOpenCard={openCard} plan={plan} />
}

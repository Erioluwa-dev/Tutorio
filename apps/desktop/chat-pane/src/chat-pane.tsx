import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState, type SyntheticEvent, type KeyboardEvent, type ReactNode } from "react"
import { AgentChat, tutorioTheme, type CustomToolRendererProps, type UIMessage } from "@tutorio/agent-ui"
import { errorText, loadChat, loadCourses, loadGoal, sendChat, type ChatCard, type ChatMessage, type Course, type Goal, type Invoke } from "./host"
import { CANVAS_TITLE_ID, CardRef, CardSummary, GoalHeader, SetupCanvas, confirmSetup, dismissSetup, draftFrom, type SetupDraft, type SetupOutcome } from "./setup-card"

/** Mirrors chat.rs MAX_MESSAGE_CHARS so the textarea stops where the backend would refuse. */
const MAX_MESSAGE_CHARS = 4000

export interface ColumnState {
  loading: boolean
  messages: ChatMessage[]
  /** The learner's text while its run works; shown as sent before the backend has stored it. */
  pending: string | null
  notice: string | null
  error: string | null
}

/** A card rides on its agent message as a tool part, so it sits in the thread where it was proposed (CardPart draws it). */
const CARD_TOOL = "setup_card"
const cardPart = (card: ChatCard) => ({ type: `tool-mcp__tutorio__${CARD_TOOL}`, toolCallId: `card${String(card.id)}`, state: "output-available", input: { cardId: card.id }, output: null })

export function toUIMessages(messages: readonly ChatMessage[], pending: string | null): UIMessage[] {
  const ui: UIMessage[] = messages.map((m) => ({
    id: `m${String(m.id)}`,
    role: m.role === "agent" ? "assistant" : "user",
    parts: m.card ? [{ type: "text", text: m.text }, cardPart(m.card)] : [{ type: "text", text: m.text }],
  }))
  if (pending !== null) ui.push({ id: "pending", role: "user", parts: [{ type: "text", text: pending }] })
  return ui
}

/** main.tsx fires this when app.js shows Chat again, so a course created meanwhile appears in the picker. */
export const CHAT_SHOWN = "tutorio:chat-shown"

const noop = () => undefined
// The pane draws its own composer below the chat (it keeps the draft across a failed send); AgentChat's is switched off.
const NoInput = () => null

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
}

function Composer({ draft, pending, onDraft, onSend }: ComposerProps) {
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
      <button type="submit" className="chat-send" aria-label="Send" disabled={pending || draft.trim() === ""}>
        <SendIcon />
      </button>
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
  picker?: ReactNode
  /** The goal header, pinned above chat and canvas. */
  goal?: ReactNode
  /** What the canvas shows; empty when nothing is open. */
  canvas?: ReactNode
  /** Narrow windows: the canvas is a bottom sheet, so the chat keeps room for its minimised header. */
  sheet?: boolean
  onOpenCard?: (cardId: number) => void
}

interface CardThread {
  cards: ReadonlyMap<number, ChatCard>
  scopeLabel: string
  onOpen: (cardId: number) => void
}

const CardThreadContext = createContext<CardThread>({ cards: new Map(), scopeLabel: "", onOpen: noop })

function CardPart({ input }: CustomToolRendererProps) {
  const { cards, scopeLabel, onOpen } = useContext(CardThreadContext)
  const card = typeof input.cardId === "number" ? cards.get(input.cardId) : undefined
  if (!card) return null
  if (card.state !== "proposed") return <CardSummary card={card} />
  return <CardRef courseTitle={scopeLabel} onOpen={() => { onOpen(card.id) }} />
}

const toolRenderers = { [CARD_TOOL]: CardPart }

/** The chat column and the canvas beside it. Stateless so every state renders in tests. */
export function ChatColumn({ state, scopeLabel, general = false, draft, onDraft, onSend, picker, goal, canvas, sheet = false, onOpenCard = noop }: ColumnProps) {
  const pending = state.pending !== null
  const alert = state.error ?? state.notice
  const thread = useMemo<CardThread>(() => ({
    cards: new Map(state.messages.flatMap((m) => (m.card ? [[m.card.id, m.card] as const] : []))),
    scopeLabel,
    onOpen: onOpenCard,
  }), [state.messages, scopeLabel, onOpenCard])
  let body: ReactNode
  if (state.loading) body = <p className="chat-quiet">Loading your conversation…</p>
  else if (state.messages.length === 0 && !pending) body = <Greeting scopeLabel={scopeLabel} general={general} />
  else body = (
    <CardThreadContext.Provider value={thread}>
      <AgentChat messages={toUIMessages(state.messages, state.pending)} onSend={noop} onStop={noop} status={pending ? "submitted" : "ready"} theme={tutorioTheme} colorMode="auto" slots={{ InputBar: NoInput }} toolRenderers={toolRenderers} />
    </CardThreadContext.Provider>
  )
  return (
    <div className="chat-pane" data-goal={goal ? true : undefined} data-sheet={sheet || undefined}>
      {goal}
      <section className="chat-column" aria-label={`Conversation: ${scopeLabel}`}>
        {picker ? <header className="chat-head">{picker}</header> : null}
        <div className="chat-body">{body}</div>
        {alert ? <p className="chat-alert" role="alert">{alert}</p> : null}
        {/* Always rendered so screen readers hear the change; a reply can take minutes, so the wait is visible too. */}
        <p className={pending ? "chat-pending" : "chat-sr"} role="status">
          {pending ? <><span className="chat-pending-dot" aria-hidden="true" />Your study agent is replying…</> : ""}
        </p>
        <Composer draft={draft} pending={pending} onDraft={onDraft} onSend={onSend} />
      </section>
      {canvas
        ? <div className="chat-canvas" data-slot="canvas" data-open="">{canvas}</div>
        : <div className="chat-canvas" data-slot="canvas" aria-hidden="true" />}
    </div>
  )
}

const EMPTY: ColumnState = { loading: true, messages: [], pending: null, notice: null, error: null }

export function ChatPane({ invoke }: { invoke: Invoke }) {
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
    if (scope !== null) loadGoal(invoke, scope).then((g) => { if (scopeRef.current === scope) setGoal(g) }, () => { setGoal(null) })
    loadChat(invoke, scope).then(
      (view) => { if (scopeRef.current === scope) setState({ ...EMPTY, loading: false, messages: view.messages }) },
      (error: unknown) => { if (scopeRef.current === scope) setState({ ...EMPTY, loading: false, error: errorText(error) }) },
    )
  }, [invoke, scope])

  const send = useCallback(() => {
    const text = draft.trim()
    if (text === "" || state.pending !== null) return
    const sentFor = scope
    setDraft("")
    setState((s) => ({ ...s, pending: text, notice: null, error: null }))
    sendChat(invoke, sentFor, text).then(
      (view) => { if (scopeRef.current === sentFor) setState({ loading: false, messages: view.messages, pending: null, notice: view.notice, error: null }) },
      (error: unknown) => {
        if (scopeRef.current !== sentFor) return
        // Input and storage errors store nothing, so the learner gets their text back to fix or resend.
        setDraft(text)
        setState((s) => ({ ...s, pending: null, error: errorText(error) }))
      },
    )
  }, [draft, invoke, scope, state.pending])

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
  const active = [...state.messages].reverse().find((m) => m.card?.state === "proposed")?.card ?? null
  const setupDraft = active ? (cardDraft?.cardId === active.id ? cardDraft.draft : draftFrom(active.payload)) : null
  const settleCard = (run: Promise<SetupOutcome>) => {
    const sentFor = scope
    setCardBusy(true)
    setCardNotice(null)
    void run.then((outcome) => {
      if (scopeRef.current !== sentFor) return
      setCardBusy(false)
      if (!outcome.ok) { setCardNotice(outcome.notice); return }
      setState((s) => ({ ...s, messages: outcome.result.messages }))
      if (outcome.result.goal) setGoal(outcome.result.goal)
    })
  }
  const openCard = useCallback(() => {
    setCollapsed(false)
    document.getElementById(CANVAS_TITLE_ID)?.focus()
  }, [])
  const canvas = active && setupDraft ? (
    <SetupCanvas card={active} courseTitle={scopeLabel} draft={setupDraft} busy={cardBusy} notice={cardNotice}
      examFromCourse={goal !== null && goal.examDate !== null && goal.examDate === active.payload.examDate}
      onDraft={(next) => { setCardDraft({ cardId: active.id, draft: next }) }}
      onConfirm={() => { settleCard(confirmSetup(invoke, active.id, setupDraft)) }}
      onDismiss={() => { settleCard(dismissSetup(invoke, active.id)) }}
      collapsed={collapsed} onToggle={() => { setCollapsed((c) => !c) }} />
  ) : null
  const header = goal && scope !== null ? <GoalHeader goal={goal} today={new Date()} /> : null
  return <ChatColumn state={state} scopeLabel={scopeLabel} general={scope === null} draft={draft} onDraft={setDraft} onSend={send} picker={picker}
    goal={header} canvas={canvas} sheet={canvas !== null} onOpenCard={openCard} />
}

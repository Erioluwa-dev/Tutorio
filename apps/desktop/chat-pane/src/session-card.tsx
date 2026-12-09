import { useEffect, useState } from "react"
import { ArrowRight, CircleCheck, CircleX, Clock, ListChecks, Play, Timer } from "lucide-react"
import { QuestionBody, type DiagnosticSession } from "./diagnostic-card"
import { errorText, startToday, type Invoke, type SessionCard, type SessionKind } from "./host"
import { minutesText } from "./plan-card"
import { CANVAS_TITLE_ID } from "./setup-card"

// K-007: today's session, a practice set or a mock exam. Proposed by the agent (or opened from the plan with
// start_today), started or dismissed in the canvas, then answered one question at a time through the diagnostic
// commands. A mock is timed and holds back its marks until the last answer or the deadline.

const KICKERS: Record<SessionKind, string> = { today: "TODAY'S SESSION", practice: "PRACTICE", mock: "MOCK EXAM" }
const LABELS: Record<SessionKind, string> = { today: "Today", practice: "Practice", mock: "Mock" }

export const sessionKicker = (kind: SessionKind) => KICKERS[kind]
export const sessionLabel = (kind: SessionKind) => LABELS[kind]

const pad = (n: number) => String(n).padStart(2, "0")

/** "mm:ss left" until the deadline (epoch ms), then "Time is up". */
export function countdownText(deadline: number, now: number): string {
  const left = Math.max(0, Math.ceil((deadline - now) / 1000))
  if (left === 0) return "Time is up"
  return `${pad(Math.floor(left / 60))}:${pad(left % 60)} left`
}

/** Ticks each second and stops once the deadline has passed. `now` seeds the first render (tests). */
export function Countdown({ deadline, now }: { deadline: number; now?: number | undefined }) {
  const [clock, setClock] = useState(() => now ?? Date.now())
  const over = clock >= deadline
  useEffect(() => {
    if (over) return undefined
    const timer = setInterval(() => {
      const t = Date.now()
      setClock(t)
      if (t >= deadline) clearInterval(timer)
    }, 1000)
    return () => { clearInterval(timer) }
  }, [deadline, over])
  return (
    <span className="session-countdown" role="timer" aria-live="off" data-over={over || undefined} data-urgent={(!over && deadline - clock <= 60_000) || undefined}>
      <Timer aria-hidden="true" size={14} />{countdownText(deadline, clock)}
    </span>
  )
}

const correctCount = (card: SessionCard) => card.payload.results.filter((r) => r.correct).length
const totalOf = (card: SessionCard) => card.payload.total || card.payload.results.length

/** True when the thread shows a reference row (the session still needs the learner), false for a one-line summary. */
export function sessionOpen(card: SessionCard): boolean {
  return card.state === "proposed" || (card.state === "confirmed" && card.payload.status !== "complete")
}

/** The one-line thread text for a finished or dismissed session. */
export function sessionSummaryText(card: SessionCard): string {
  const label = sessionLabel(card.payload.sessionKind)
  if (card.state === "dismissed") return `${label} dismissed · nothing changed`
  const score = `${String(correctCount(card))} of ${String(totalOf(card))}`
  return card.payload.sessionKind === "mock" ? `${label} · ${score}` : `${label} · ${score} correct`
}

/** A session still to start or finish, in the thread: points at the canvas. */
export function SessionRef({ card, onOpen }: { card: SessionCard; onOpen: () => void }) {
  const meta = card.state === "proposed" ? "Waiting for you to start" : `${String(card.payload.answered)} of ${String(card.payload.total)} answered`
  return (
    <button type="button" className="chat-card-ref session-ref" onClick={onOpen}>
      <span className="chat-card-ref-icon" aria-hidden="true"><ListChecks size={18} /></span>
      <span className="chat-card-ref-kicker">Opened in canvas</span>
      <span className="chat-card-ref-title">{`${sessionLabel(card.payload.sessionKind)} · ${card.payload.topic}`}</span>
      <span className="chat-card-ref-meta">{meta}</span>
    </button>
  )
}

export function SessionSummary({ card }: { card: SessionCard }) {
  return <p className="chat-card-line session-line" data-state={card.state}>{sessionSummaryText(card)}</p>
}

export type TodayOutcome = { ok: true; card: SessionCard } | { ok: false; notice: string }

/** start_today for the plan's button. Never rejects: "Set your weekly study hours first." comes back as the notice. */
export async function openToday(invoke: Invoke, courseId: string): Promise<TodayOutcome> {
  try {
    return { ok: true, card: await startToday(invoke, courseId) }
  } catch (error: unknown) {
    return { ok: false, notice: errorText(error) }
  }
}

/** The mock's "Time is up…" refusal: the session is over, so the pane re-reads the card for its marks. */
export const isTimeUp = (notice: string) => notice.startsWith("Time is up")

function CompleteBody({ card }: { card: SessionCard }) {
  if (card.payload.status !== "complete") return <p className="setup-lede">Saving your results…</p>
  return (
    <div className="setup-form session-results">
      <p className="diag-score"><ListChecks aria-hidden="true" size={18} />{`${String(correctCount(card))} of ${String(totalOf(card))} correct`}</p>
      <ol className="diag-results">
        {card.payload.results.map((r, i) => (
          <li key={i} data-correct={r.correct}>
            {r.correct ? <CircleCheck aria-hidden="true" size={16} /> : <CircleX aria-hidden="true" size={16} />}
            <span className="diag-result-concept">{r.concept}</span>
            <span className="diag-result-verdict">{r.correct ? "Correct" : "Not quite"}</span>
          </li>
        ))}
      </ol>
    </div>
  )
}

interface SessionCanvasProps {
  card: SessionCard
  /** The started session for this card, or null (proposed, or still loading). */
  session: DiagnosticSession | null
  busy: boolean
  notice: string | null
  onStart: () => void
  onDismiss: () => void
  onAnswer: (answer: string) => void
  onCheck: () => void
  onNext: () => void
  onClose: () => void
  collapsed?: boolean
  onToggle?: () => void
  /** Seeds the countdown's clock (tests); the live pane omits it. */
  now?: number | undefined
}

/** Stateless apart from the countdown's clock; ChatPane owns the session. Reuses the setup canvas shell and the diagnostic question form. */
export function SessionCanvas({ card, session, busy, notice, onStart, onDismiss, onAnswer, onCheck, onNext, onClose, collapsed = false, onToggle, now }: SessionCanvasProps) {
  const live = session?.cardId === card.id ? session : null
  const { sessionKind, title: cardTitle, topic, minutes } = card.payload
  const mock = sessionKind === "mock"
  const proposed = card.state === "proposed"
  // A live session decides while its last feedback is up; without one, the card's status does.
  const complete = !proposed && (live ? live.finished || (card.payload.status === "complete" && live.feedback === null) : card.payload.status === "complete")
  const question = complete ? null : (live?.question ?? null)
  const deadline = question?.deadline ?? card.payload.deadline
  let title: string
  let status: string
  let body
  let actions
  if (proposed) {
    title = cardTitle
    status = "Needs your OK"
    body = (
      <div className="setup-form session-proposal">
        <p className="session-topic">{`Topic: ${topic}`}</p>
        <p className="session-minutes"><Clock aria-hidden="true" size={14} />{minutesText(minutes)}</p>
        {mock ? <p className="session-mock-note">Timed. No hints or feedback until you finish.</p> : null}
      </div>
    )
    actions = (
      <>
        <button type="button" className="setup-secondary" disabled={busy} onClick={onDismiss}>Dismiss</button>
        <button type="button" className="setup-primary" disabled={busy} onClick={onStart}><Play aria-hidden="true" size={16} />Start</button>
      </>
    )
  } else if (complete) {
    title = `${cardTitle} complete`
    status = "Done"
    body = <CompleteBody card={card} />
    actions = <button type="button" className="setup-primary" onClick={onClose}>Close</button>
  } else if (question && live) {
    title = cardTitle
    status = `${String(question.index + 1)} of ${String(question.total)}`
    body = <QuestionBody question={question} session={live} busy={busy} onAnswer={onAnswer} onCheck={onCheck} />
    actions = live.feedback
      ? <button type="button" className="setup-primary" onClick={onNext}>{live.feedback.next ? "Next" : "See results"}<ArrowRight aria-hidden="true" size={16} /></button>
      : <button type="button" className="setup-primary" disabled={busy || live.answer.trim() === ""} onClick={onCheck}>{mock ? "Save answer" : "Check"}</button>
  } else {
    title = cardTitle
    status = "In progress"
    body = <p className="setup-lede">Loading your question…</p>
    actions = null
  }
  const toggleLabel = collapsed ? "Expand session" : "Minimise session"
  return (
    <section className="setup session" aria-labelledby={CANVAS_TITLE_ID} data-collapsed={collapsed || undefined} data-card={card.id} data-session-kind={sessionKind}>
      {onToggle ? (
        <button type="button" className="setup-grab" onClick={onToggle} aria-expanded={!collapsed} aria-label={toggleLabel}>
          <span className="setup-grab-bar" aria-hidden="true" />
        </button>
      ) : null}
      <header className="setup-head">
        <span className="diag-tile session-tile" aria-hidden="true"><ListChecks size={20} /></span>
        <div className="setup-titles">
          <p className="setup-kicker">{sessionKicker(sessionKind)}</p>
          <h2 id={CANVAS_TITLE_ID} className="setup-title" tabIndex={-1} title={title}>{title}</h2>
        </div>
        {mock && question && live && deadline !== null ? <Countdown deadline={deadline} now={now} /> : null}
        <span className="setup-status" data-tone={question && live ? "count" : undefined}>{status}</span>
      </header>
      <div className="setup-scroll">{body}</div>
      {notice ? <p className="setup-notice" role="alert">{notice}</p> : null}
      {actions ? <footer className="setup-actions">{actions}</footer> : null}
    </section>
  )
}

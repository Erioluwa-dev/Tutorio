import { useId, type SyntheticEvent } from "react"
import { ArrowRight, CircleCheck, CircleX, Code, ListChecks, Play } from "lucide-react"
import { answerQuestion, confirmDiagnostic, errorText, loadChat, loadQuestion, type AnswerFeedback, type CardResult, type ChatMessage, type DiagnosticCard, type DiagnosticQuestion, type Invoke } from "./host"
import { CANVAS_TITLE_ID, type Measuring } from "./setup-card"

// K-005: the diagnostic the agent proposes opens in the canvas. The learner starts or dismisses it, then answers one
// question at a time; code marks each answer and says why. The pane never holds a key before the answer is marked:
// diagnostic_current sends no expected answer, and the card's `items` are not read.

/** Where the learner is in a started diagnostic. ChatPane owns it; the canvas only draws it. */
export interface DiagnosticSession {
  cardId: number
  /** The question being answered; null while it loads, and once the last one is done. */
  question: DiagnosticQuestion | null
  /** The learner's answer as typed, or the chosen option's text. */
  answer: string
  /** Set once the current answer is marked; cleared by Next. */
  feedback: AnswerFeedback | null
  finished: boolean
}

export function sessionFor(cardId: number, question: DiagnosticQuestion | null): DiagnosticSession {
  return { cardId, question, answer: "", feedback: null, finished: question === null }
}

/** Next question (or See results): moves to the question the marked answer brought back, without another call. */
export function advance(session: DiagnosticSession): DiagnosticSession {
  if (!session.feedback) return session
  return sessionFor(session.cardId, session.feedback.next)
}

/** The header's progress while a diagnostic is being answered. */
export function measuringFor(card: DiagnosticCard, session: DiagnosticSession | null): Measuring | null {
  if (card.state !== "confirmed" || card.payload.status !== "active") return null
  const live = session?.cardId === card.id ? session : null
  const answered = live?.question ? live.question.index + (live.feedback ? 1 : 0) : card.payload.answered
  const total = live?.question?.total ?? card.payload.total
  return { answered, total }
}

export type StartOutcome = { ok: true; result: CardResult; question: DiagnosticQuestion | null } | { ok: false; notice: string }
export type QuestionOutcome = { ok: true; question: DiagnosticQuestion | null } | { ok: false; notice: string }
export type CheckOutcome = { ok: true; session: DiagnosticSession } | { ok: false; notice: string }

/** Confirms the card, then reads its first question. Never rejects. */
export async function startDiagnostic(invoke: Invoke, cardId: number): Promise<StartOutcome> {
  try {
    const result = await confirmDiagnostic(invoke, cardId)
    return { ok: true, result, question: await loadQuestion(invoke, cardId) }
  } catch (error: unknown) {
    return { ok: false, notice: errorText(error) }
  }
}

/** Reads the question to answer now, as when the pane reopens on a diagnostic already under way. Never rejects. */
export async function openQuestion(invoke: Invoke, cardId: number): Promise<QuestionOutcome> {
  try {
    return { ok: true, question: await loadQuestion(invoke, cardId) }
  } catch (error: unknown) {
    return { ok: false, notice: errorText(error) }
  }
}

/** Sends the current answer for marking. Never rejects: a refusal comes back as the notice, and the answer stays as typed. */
export async function checkAnswer(invoke: Invoke, session: DiagnosticSession): Promise<CheckOutcome> {
  const question = session.question
  if (!question) return { ok: false, notice: "This diagnostic is finished." }
  const answer = session.answer.trim()
  if (answer === "") return { ok: false, notice: "Write or choose an answer first." }
  try {
    return { ok: true, session: { ...session, feedback: await answerQuestion(invoke, session.cardId, question.index, answer) } }
  } catch (error: unknown) {
    return { ok: false, notice: errorText(error) }
  }
}

/** A checked answer and, when it was marked, the thread re-read after it (null if that read failed). */
export type CheckReload = CheckOutcome & { messages: ChatMessage[] | null }

/**
 * Checks the answer, then re-reads the thread so its copy of the card counts the answer. A session or mock gets no
 * message event after an answer, and a diagnostic gets one only when a comment run stores something. Never rejects.
 */
export async function checkAndReload(invoke: Invoke, session: DiagnosticSession, courseId: string | null): Promise<CheckReload> {
  const outcome = await checkAnswer(invoke, session)
  if (!outcome.ok) return { ...outcome, messages: null }
  try {
    return { ...outcome, messages: (await loadChat(invoke, courseId)).messages }
  } catch {
    return { ...outcome, messages: null }
  }
}

const LETTERS = ["A", "B", "C", "D", "E", "F", "G", "H"]
const letter = (i: number) => LETTERS[i] ?? String(i + 1)

/** Which option the expected answer names: the option's text, its letter, or its position. -1 when none matches. */
export function expectedOption(options: readonly string[], expected: string | number | null): number {
  if (expected === null) return -1
  if (typeof expected === "number") return Number.isInteger(expected) && expected >= 0 && expected < options.length ? expected : -1
  const text = expected.trim()
  const byText = options.findIndex((o) => o.trim() === text)
  if (byText >= 0) return byText
  const byLetter = LETTERS.indexOf(text.toUpperCase())
  return byLetter >= 0 && byLetter < options.length ? byLetter : -1
}

/** The one line of feedback under a marked answer. */
export function verdictText(question: DiagnosticQuestion, feedback: AnswerFeedback): string {
  if (feedback.correct === null) return "Saved"
  if (feedback.correct) return "Correct."
  if (feedback.expected === null) return "Not quite."
  const i = question.options ? expectedOption(question.options, feedback.expected) : -1
  const shown = question.options && i >= 0 ? `${letter(i)}. ${question.options[i] ?? ""}` : String(feedback.expected)
  return `Not quite. The answer is ${shown}.`
}

const correctCount = (card: DiagnosticCard) => card.payload.results.filter((r) => r.correct).length
const totalOf = (card: DiagnosticCard) => card.payload.total || card.payload.results.length

/** A diagnostic still to start or finish, in the thread: points at the canvas. */
export function DiagnosticRef({ card, courseTitle, onOpen }: { card: DiagnosticCard; courseTitle: string; onOpen: () => void }) {
  const meta = card.state === "proposed" ? "Waiting for you to start" : `${String(card.payload.answered)} of ${String(card.payload.total)} answered`
  return (
    <button type="button" className="chat-card-ref" onClick={onOpen}>
      <span className="chat-card-ref-icon" aria-hidden="true"><ListChecks size={18} /></span>
      <span className="chat-card-ref-kicker">Opened in canvas</span>
      <span className="chat-card-ref-title">{`Diagnostic · ${courseTitle}`}</span>
      <span className="chat-card-ref-meta">{meta}</span>
    </button>
  )
}

/** A finished or dismissed diagnostic in the thread: one line. */
export function DiagnosticSummary({ card }: { card: DiagnosticCard }) {
  const text = card.state === "dismissed"
    ? "Diagnostic dismissed · nothing changed"
    : `Diagnostic · ${String(correctCount(card))} of ${String(totalOf(card))} correct`
  return <p className="chat-card-line" data-state={card.state}>{text}</p>
}

/** True when the thread shows a reference row (the card still needs the learner), false for a one-line summary. */
export function diagnosticOpen(card: DiagnosticCard): boolean {
  return card.state === "proposed" || (card.state === "confirmed" && card.payload.status === "active")
}

interface DiagnosticCanvasProps {
  card: DiagnosticCard
  courseTitle: string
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
}

function MarkedTag({ label, tone }: { label: string; tone: "mine" | "key" }) {
  return (
    <span className="diag-tag" data-tone={tone}>
      {tone === "key" ? <CircleCheck aria-hidden="true" size={14} /> : <CircleX aria-hidden="true" size={14} />}
      {label}
    </span>
  )
}

/** The question form, shared with sessions (session-card.tsx). An unmarked answer (a mock's) only says Saved. */
export function QuestionBody({ question, session, busy, onAnswer, onCheck }: { question: DiagnosticQuestion; session: DiagnosticSession; busy: boolean; onAnswer: (answer: string) => void; onCheck: () => void }) {
  const id = useId()
  const feedback = session.feedback
  const locked = busy || feedback !== null
  const marked = feedback !== null && feedback.correct !== null
  const keyIndex = marked && question.options ? expectedOption(question.options, feedback.expected) : -1
  const submit = (event: SyntheticEvent) => {
    event.preventDefault()
    if (!locked) onCheck()
  }
  let field
  if (question.options) {
    field = (
      <div className="diag-options" role="radiogroup" aria-labelledby={`${id}-prompt`}>
        {question.options.map((option, i) => {
          const chosen = session.answer === option
          return (
            <button key={`${String(i)}-${option}`} type="button" role="radio" aria-checked={chosen} className="setup-scale-opt diag-option" disabled={locked}
              data-correct={marked && i === keyIndex ? true : undefined} onClick={() => { onAnswer(option) }}>
              <span className="setup-scale-n">{letter(i)}</span>
              <span className="diag-option-text">{option}</span>
              {feedback && feedback.correct !== null && chosen ? <MarkedTag label="Your answer" tone="mine" /> : null}
              {marked && i === keyIndex ? <MarkedTag label="Correct answer" tone="key" /> : null}
            </button>
          )
        })}
      </div>
    )
  } else {
    const long = question.kind === "written" || question.kind === "sql"
    field = (
      <div className="setup-field">
        <label htmlFor={`${id}-answer`}>Your answer</label>
        {long
          ? <textarea id={`${id}-answer`} className="setup-control" rows={question.kind === "sql" ? 6 : 4} value={session.answer} readOnly={locked} spellCheck={question.kind !== "sql"} onChange={(event) => { onAnswer(event.target.value) }} />
          : <input id={`${id}-answer`} className="setup-control" inputMode={question.kind === "number" ? "decimal" : "text"} autoComplete="off" value={session.answer} readOnly={locked} onChange={(event) => { onAnswer(event.target.value) }} />}
        {feedback?.correct === false && feedback.expected !== null
          ? <p className="diag-key"><MarkedTag label="Correct answer" tone="key" />{String(feedback.expected)}</p>
          : null}
      </div>
    )
  }
  return (
    <form id={`${id}-form`} className="setup-form diag-question" onSubmit={submit} data-form="diagnostic">
      <div className="diag-meta">
        <p className="diag-count">{`Question ${String(question.index + 1)} of ${String(question.total)}`}</p>
        <p className="diag-topic">{`Topic: ${question.concept}`}</p>
      </div>
      <div className="diag-progress" aria-hidden="true">
        {Array.from({ length: question.total }, (_, i) => (
          <span key={i} className="diag-seg" data-step={i < question.index ? "done" : i === question.index ? "current" : "todo"} />
        ))}
      </div>
      <p className="diag-prompt" id={`${id}-prompt`}>{question.prompt}</p>
      {field}
      {feedback?.correct === null ? <p className="diag-saved" role="status">Saved</p> : null}
      {feedback && feedback.correct !== null ? (
        <div className="diag-feedback" role="status" data-correct={feedback.correct}>
          <p className="diag-verdict">
            {feedback.correct ? <CircleCheck aria-hidden="true" size={18} /> : <CircleX aria-hidden="true" size={18} />}
            {verdictText(question, feedback)}
          </p>
          {feedback.explanation ? <p className="diag-explanation">{feedback.explanation}</p> : null}
          <p className="diag-marked"><Code aria-hidden="true" size={14} />Marked by code</p>
        </div>
      ) : null}
    </form>
  )
}

function CompleteBody({ card }: { card: DiagnosticCard }) {
  if (card.payload.status !== "complete") return <p className="setup-lede">Saving your results…</p>
  return (
    <div className="setup-form">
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

/** Stateless so every state renders in tests; ChatPane owns the session. Reuses the setup canvas shell. */
export function DiagnosticCanvas({ card, courseTitle, session, busy, notice, onStart, onDismiss, onAnswer, onCheck, onNext, onClose, collapsed = false, onToggle }: DiagnosticCanvasProps) {
  const live = session?.cardId === card.id ? session : null
  const proposed = card.state === "proposed"
  // A live session decides: the comment after the last answer reloads the card as complete before See results.
  const complete = !proposed && (live ? live.finished : card.payload.status === "complete")
  const question = complete ? null : (live?.question ?? null)
  let title: string
  let status: string
  let body
  let actions
  if (proposed) {
    title = "Find your starting point"
    status = "Needs your OK"
    body = (
      <>
        <p className="setup-lede">Your study agent wants to check where you stand with a few short questions. Code marks each answer; nothing changes your goal.</p>
        <div className="setup-form">
          <p className="setup-label">What it covers</p>
          <ul className="diag-concepts">{card.payload.concepts.map((c) => <li key={c}>{c}</li>)}</ul>
        </div>
      </>
    )
    actions = (
      <>
        <button type="button" className="setup-secondary" disabled={busy} onClick={onDismiss}>Dismiss</button>
        <button type="button" className="setup-primary" disabled={busy} onClick={onStart}><Play aria-hidden="true" size={16} />Start diagnostic</button>
      </>
    )
  } else if (complete) {
    title = "Diagnostic complete"
    status = "Done"
    body = <CompleteBody card={card} />
    actions = <button type="button" className="setup-primary" onClick={onClose}>Close</button>
  } else if (question && live) {
    title = `${courseTitle} check-in`
    status = `${String(question.index + 1)} of ${String(question.total)}`
    body = <QuestionBody question={question} session={live} busy={busy} onAnswer={onAnswer} onCheck={onCheck} />
    actions = live.feedback
      ? <button type="button" className="setup-primary" onClick={onNext}>{live.feedback.next ? "Next question" : "See results"}<ArrowRight aria-hidden="true" size={16} /></button>
      : <button type="button" className="setup-primary" disabled={busy || live.answer.trim() === ""} onClick={onCheck}>Check</button>
  } else {
    title = "Diagnostic"
    status = "In progress"
    body = <p className="setup-lede">Loading your question…</p>
    actions = null
  }
  const toggleLabel = collapsed ? "Expand diagnostic" : "Minimise diagnostic"
  return (
    <section className="setup diagnostic" aria-labelledby={CANVAS_TITLE_ID} data-collapsed={collapsed || undefined} data-card={card.id}>
      {onToggle ? (
        <button type="button" className="setup-grab" onClick={onToggle} aria-expanded={!collapsed} aria-label={toggleLabel}>
          <span className="setup-grab-bar" aria-hidden="true" />
        </button>
      ) : null}
      <header className="setup-head">
        <span className="diag-tile" aria-hidden="true"><ListChecks size={20} /></span>
        <div className="setup-titles">
          <p className="setup-kicker">{question && live ? "Diagnostic" : `Diagnostic · ${courseTitle} check-in`}</p>
          <h2 id={CANVAS_TITLE_ID} className="setup-title" tabIndex={-1} title={title}>{title}</h2>
        </div>
        <span className="setup-status" data-tone={question && live ? "count" : undefined}>{status}</span>
      </header>
      <div className="setup-scroll">{body}</div>
      {notice ? <p className="setup-notice" role="alert">{notice}</p> : null}
      {actions ? <footer className="setup-actions">{actions}</footer> : null}
    </section>
  )
}

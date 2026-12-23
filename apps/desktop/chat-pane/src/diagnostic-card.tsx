import { useId, type KeyboardEvent, type SyntheticEvent } from "react"
import { ArrowRight, CircleCheck, CircleX, Code } from "lucide-react"
import { answerQuestion, confirmDiagnostic, errorText, loadChat, loadQuestion, type AnswerFeedback, type CardResult, type ChatMessage, type DiagnosticCard, type DiagnosticQuestion, type DiagnosticResult, type Invoke } from "./host"
import { OpenRow, type Measuring } from "./setup-card"

// K-005: the diagnostic the agent proposes runs inside the conversation. The learner starts or dismisses it, then answers one
// question at a time; code marks each answer and says why. The pane never holds a key before the answer is marked:
// diagnostic_current sends no expected answer, and the card's `items` are not read.

/** Where the learner is in a started diagnostic. ChatPane owns it; the card only draws it. */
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

/** What the pane takes over after a check. A null session or thread means it keeps the one it has. */
export type CheckReload =
  | { ok: true; session: DiagnosticSession; messages: ChatMessage[] | null }
  | { ok: false; notice: string; session: DiagnosticSession | null; messages: ChatMessage[] | null }

async function rereadThread(invoke: Invoke, courseId: string | null): Promise<ChatMessage[] | null> {
  try {
    return (await loadChat(invoke, courseId)).messages
  } catch {
    return null
  }
}

/**
 * Checks the answer, then re-reads the thread so its copy of the card counts the answer. A session or mock gets no
 * message event after an answer, and a diagnostic gets one only when a comment run stores something. A refusal can mean
 * the set moved on elsewhere (answered or finished in another view, or out of time), so the pane follows it rather than
 * staying on a question that can no longer be answered. Never rejects.
 */
export async function checkAndReload(invoke: Invoke, session: DiagnosticSession, courseId: string | null): Promise<CheckReload> {
  const outcome = await checkAnswer(invoke, session)
  if (outcome.ok) return { ...outcome, messages: await rereadThread(invoke, courseId) }
  const now = await openQuestion(invoke, session.cardId)
  if (!now.ok || now.question?.index === session.question?.index) return { ...outcome, session: null, messages: null }
  return { ...outcome, session: sessionFor(session.cardId, now.question), messages: await rereadThread(invoke, courseId) }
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

const NO_MARKS = "No answers marked here"
const correctCount = (results: readonly DiagnosticResult[]) => results.filter((r) => r.correct).length
/** A set finished somewhere else can hold fewer marks than it has questions, so only what was marked here is scored. */
const notHere = (results: readonly DiagnosticResult[], total: number) => Math.max(total - results.length, 0)
const scoreHeading = (results: readonly DiagnosticResult[]) => (results.length === 0 ? NO_MARKS : `${String(correctCount(results))} of ${String(results.length)} correct`)

/** A mock's score above its results. */
export function mockHeading(results: readonly DiagnosticResult[], total: number): string {
  const line = scoreLine(results, total, true)
  return line === NO_MARKS ? line : `${line} correct`
}

/** A finished set's score in one line. A mock counts what was left unanswered against it. */
export function scoreLine(results: readonly DiagnosticResult[], total: number, mock = false): string {
  if (mock) {
    const of = total || results.length
    return of === 0 ? NO_MARKS : `${String(correctCount(results))} of ${String(of)}`
  }
  const missing = results.length === 0 ? 0 : notHere(results, total)
  return missing === 0 ? scoreHeading(results) : `${scoreHeading(results)}, ${String(missing)} not answered here`
}

/** A diagnostic holds one attempt per topic, and only the topic open when the help came is left out of readiness. */
type HelpScope = "topic" | "set"
const HELP_WARNING: Record<HelpScope, string> = {
  topic: "Help from the chat means the topic you're on won't count toward your readiness.",
  set: "Help from the chat means this set won't count toward your readiness.",
}
const HELPED: Record<HelpScope, string> = {
  topic: "You had help from the chat. Topics you had help on don't count toward your readiness.",
  set: "You had help from the chat, so this set doesn't count toward your readiness.",
}

/** Says when chat help keeps work out of readiness: a warning while the set is open, the outcome once it happened. */
export function HelpNote({ scope, assisted, open }: { scope: HelpScope; assisted: boolean; open: boolean }) {
  if (assisted) return <p className="diag-help">{HELPED[scope]}</p>
  return open ? <p className="diag-help">{HELP_WARNING[scope]}</p> : null
}

/** The score above a finished set's results. Not for a mock: it holds no chat help and has its own count. */
export function Score({ scope, results, total, assisted }: { scope: HelpScope; results: readonly DiagnosticResult[]; total: number; assisted: boolean }) {
  const missing = results.length === 0 ? 0 : notHere(results, total)
  return (
    <>
      <p className="diag-score">{scoreHeading(results)}</p>
      {missing > 0 ? <p className="diag-missing">{`Not answered here: ${String(missing)} of ${String(total)} questions.`}</p> : null}
      <HelpNote scope={scope} assisted={assisted} open={false} />
    </>
  )
}

/** A diagnostic still to start or finish, in the thread, when another card is the one being worked on. */
export function DiagnosticRef({ card, courseTitle, onOpen }: { card: DiagnosticCard; courseTitle: string; onOpen: () => void }) {
  const meta = card.state === "proposed" ? "Waiting for you to start" : `${String(card.payload.answered)} of ${String(card.payload.total)} answered`
  return <OpenRow title={`Diagnostic · ${courseTitle}`} meta={meta} onOpen={onOpen} />
}

/** A finished or dismissed diagnostic in the thread: one line. */
export function DiagnosticSummary({ card }: { card: DiagnosticCard }) {
  const text = card.state === "dismissed"
    ? "Diagnostic dismissed · nothing changed"
    : `Diagnostic · ${scoreLine(card.payload.results, card.payload.total)}`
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
    const options = question.options
    const picked = options.indexOf(session.answer)
    // One tab stop for the group, and the arrows choose, as with native radio buttons.
    const onOptionKey = (event: KeyboardEvent<HTMLDivElement>) => {
      const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key]
      if (step === undefined || locked) return
      event.preventDefault()
      const next = (Math.max(picked, 0) + step + options.length) % options.length
      const option = options[next]
      if (option === undefined) return
      onAnswer(option)
      event.currentTarget.querySelectorAll<HTMLButtonElement>("[role=radio]")[next]?.focus()
    }
    field = (
      <div className="diag-options" role="radiogroup" aria-labelledby={`${id}-prompt`} onKeyDown={onOptionKey}>
        {options.map((option, i) => {
          const chosen = session.answer === option
          return (
            <button key={`${String(i)}-${option}`} type="button" role="radio" aria-checked={chosen} tabIndex={i === Math.max(picked, 0) ? 0 : -1} className="setup-scale-opt diag-option" disabled={locked}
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
      <Score scope="topic" results={card.payload.results} total={card.payload.total} assisted={card.payload.assisted} />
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

/** Stateless so every state renders in tests; ChatPane owns the session. Reuses the setup card shell. */
export function DiagnosticCanvas({ card, courseTitle, session, busy, notice, onStart, onDismiss, onAnswer, onCheck, onNext, onClose }: DiagnosticCanvasProps) {
  const titleId = useId()
  const live = session?.cardId === card.id ? session : null
  const proposed = card.state === "proposed"
  // A live session decides: the comment after the last answer reloads the card as complete before See results.
  const complete = !proposed && (live ? live.finished : card.payload.status === "complete")
  const question = complete ? null : (live?.question ?? null)
  let title: string
  // The question form says how far along it is, so the header does not repeat it.
  let status: string | null = null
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
        <button type="button" className="setup-primary" disabled={busy} onClick={onStart}>Start diagnostic</button>
      </>
    )
  } else if (complete) {
    title = "Diagnostic complete"
    status = "Done"
    body = <CompleteBody card={card} />
    actions = <button type="button" className="setup-primary" onClick={onClose}>Close</button>
  } else if (question && live) {
    title = `${courseTitle} check-in`
    body = <QuestionBody question={question} session={live} busy={busy} onAnswer={onAnswer} onCheck={onCheck} />
    actions = (
      <>
        <HelpNote scope="topic" assisted={card.payload.assisted} open={card.payload.status === "active"} />
        {live.feedback
          ? <button type="button" className="setup-primary" onClick={onNext}>{live.feedback.next ? "Next question" : "See results"}<ArrowRight aria-hidden="true" size={16} /></button>
          : <button type="button" className="setup-primary" disabled={busy || live.answer.trim() === ""} onClick={onCheck}>Check</button>}
      </>
    )
  } else {
    title = "Diagnostic"
    status = "In progress"
    body = <p className="setup-lede">Loading your question…</p>
    actions = null
  }
  return (
    <section className="setup diagnostic" aria-labelledby={titleId} data-card={card.id}>
      <header className="setup-head">
        <div className="setup-titles">
          <p className="setup-kicker">{question && live ? "Diagnostic" : `Diagnostic · ${courseTitle} check-in`}</p>
          <h2 id={titleId} data-card-title="" className="setup-title" tabIndex={-1} title={title}>{title}</h2>
        </div>
        {status ? <span className="setup-status">{status}</span> : null}
      </header>
      <div className="setup-scroll">{body}</div>
      {notice ? <p className="setup-notice" role="alert">{notice}</p> : null}
      {actions ? <footer className="setup-actions">{actions}</footer> : null}
    </section>
  )
}

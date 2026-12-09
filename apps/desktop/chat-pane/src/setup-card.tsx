import { Calendar, Target } from "lucide-react"
import { useId, type KeyboardEvent, type SyntheticEvent } from "react"
import { confirmCard, dismissCard, errorText, type CardResult, type Goal, type Invoke, type SetupCard, type SetupPayload } from "./host"

// K-004 (D-40): the goal setup the agent proposes opens in the canvas beside the chat. The learner edits it, then
// confirms or dismisses it; only a confirm changes the study record, and what is saved is the learner's version.

/** Mirrors study.rs validate_goal so the stepper and target stop where the backend would refuse. */
export const HOURS_MIN = 1
export const HOURS_MAX = 80
export const PREPAREDNESS = ["Haven't started", "Shaky", "Getting there", "Mostly ready", "Exam-ready"] as const

/** UNILAG scale, as study.rs grade_for_percent. Shown live while editing; the server's grade is the one stored views show. */
export function gradeFor(percent: number): string {
  if (percent >= 70) return "A"
  if (percent >= 60) return "B"
  if (percent >= 50) return "C"
  if (percent >= 45) return "D"
  if (percent >= 40) return "E"
  return "F"
}

/** The form's values: the target is the raw text so a half-typed number is not rewritten under the learner. */
export interface SetupDraft {
  examDate: string
  target: string
  preparedness: number
  hours: number
}

export function draftFrom(payload: SetupPayload): SetupDraft {
  return { examDate: payload.examDate ?? "", target: String(payload.targetPercent), preparedness: payload.preparedness, hours: payload.hoursPerWeek }
}

/** The payload to save, or what to fix first. The backend checks again with the shared goal validation. */
export function payloadFrom(draft: SetupDraft): SetupPayload | string {
  const target = /^\d{1,3}$/.test(draft.target) ? Number(draft.target) : NaN
  if (!(target >= 1 && target <= 100)) return "Set a target score between 1 and 100 percent."
  if (draft.examDate !== "" && !/^\d{4}-\d{2}-\d{2}$/.test(draft.examDate)) return "Use a valid exam date."
  return { examDate: draft.examDate === "" ? null : draft.examDate, targetPercent: target, preparedness: draft.preparedness, hoursPerWeek: draft.hours }
}

export type SetupOutcome = { ok: true; result: CardResult } | { ok: false; notice: string }

/** Never rejects: a refusal (card no longer proposed, a value out of range) comes back as the notice to show. */
export async function confirmSetup(invoke: Invoke, cardId: number, draft: SetupDraft): Promise<SetupOutcome> {
  const payload = payloadFrom(draft)
  if (typeof payload === "string") return { ok: false, notice: payload }
  try {
    return { ok: true, result: await confirmCard(invoke, cardId, payload) }
  } catch (error: unknown) {
    return { ok: false, notice: errorText(error) }
  }
}

export async function dismissSetup(invoke: Invoke, cardId: number): Promise<SetupOutcome> {
  try {
    return { ok: true, result: await dismissCard(invoke, cardId) }
  } catch (error: unknown) {
    return { ok: false, notice: errorText(error) }
  }
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]

/** "2027-01-14" as "14 Jan 2027", read as a calendar date so no time zone moves it. */
export function shortDate(date: string): string {
  const [y, m, d] = date.split("-").map(Number)
  const month = MONTHS[(m ?? 0) - 1]
  return month && y && d ? `${String(d)} ${month} ${String(y)}` : date
}

/** Whole calendar days from the learner's today to the exam date. */
export function daysLeft(examDate: string, today: Date): number {
  const [y = 0, m = 1, d = 1] = examDate.split("-").map(Number)
  return Math.round((Date.UTC(y, m - 1, d) - Date.UTC(today.getFullYear(), today.getMonth(), today.getDate())) / 86_400_000)
}

function daysText(examDate: string | null, today: Date): string {
  if (examDate === null) return "No exam date yet"
  const days = daysLeft(examDate, today)
  if (days < 0) return "Exam date passed"
  if (days === 0) return "Exam today"
  return days === 1 ? "1 day left" : `${String(days)} days left`
}

/** Diagnostic progress while one is being answered (K-005). */
export interface Measuring {
  answered: number
  total: number
}

/** Bars are drawn from stepped data attributes (no inline style): a percent rounded to the nearest 5, kept in 0..100. */
export function barStep(percent: number): number {
  return Math.min(100, Math.max(0, Math.round(percent / 5) * 5))
}

/** The goal header's bar, in stepped percent of its width: the measured fill, the hatched gap from the fill up to the
 *  target (0 once the target is reached) and the target tick. Nothing measured: no fill and no gap, only the tick. */
export interface GoalBar {
  fill: number | null
  gap: number
  target: number
}

export function goalBar(measuredPercent: number | null, targetPercent: number): GoalBar {
  const target = barStep(targetPercent)
  if (measuredPercent === null) return { fill: null, gap: 0, target }
  const fill = barStep(measuredPercent)
  return { fill, gap: Math.max(0, target - fill), target }
}

/** Pinned above chat and canvas for a course conversation. Readiness is measured from K-006 on. */
export function GoalHeader({ goal, today, measuring = null, readiness = null, measuredPercent = null }: { goal: Goal; today: Date; measuring?: Measuring | null; readiness?: string | null; measuredPercent?: number | null }) {
  const bar = goalBar(measuredPercent, goal.targetPercent)
  return (
    <header className="chat-goal" aria-label="Your goal">
      <strong className="chat-goal-course">{goal.title}</strong>
      <span className="chat-goal-days"><Calendar aria-hidden="true" size={14} />{daysText(goal.examDate, today)}</span>
      <span className="chat-goal-bar" aria-hidden="true" data-measured-step={bar.fill ?? undefined} data-target-step={bar.target}>
        {bar.fill === null ? null : <span className="chat-goal-bar-fill" />}
        {bar.gap > 0 ? <span className="chat-goal-bar-gap" /> : null}
        <span className="chat-goal-bar-target" />
      </span>
      <span className="chat-goal-target">{`Target ${String(goal.targetPercent)}% · ${goal.targetGrade}`}</span>
      <span className="chat-goal-readiness" data-measuring={measuring ? true : undefined}>
        {measuring ? `Measuring · ${String(measuring.answered)} of ${String(measuring.total)}` : `Readiness: ${readiness ?? "Not measured yet"}`}
      </span>
    </header>
  )
}

/** A settled card in the thread: one line saying what happened. */
export function CardSummary({ card }: { card: SetupCard }) {
  const { examDate, targetPercent, hoursPerWeek } = card.payload
  const text = card.state === "dismissed"
    ? "Setup dismissed · nothing changed"
    : `Setup confirmed · ${examDate === null ? "no exam date" : `exam ${shortDate(examDate)}`} · Target ${String(targetPercent)}% · ${gradeFor(targetPercent)} · ${String(hoursPerWeek)} h/week`
  return <p className="chat-card-line" data-state={card.state}>{text}</p>
}

/** A proposed card in the thread: points at the canvas, where the card itself is. */
export function CardRef({ courseTitle, onOpen }: { courseTitle: string; onOpen: () => void }) {
  return (
    <button type="button" className="chat-card-ref" onClick={onOpen}>
      <span className="chat-card-ref-icon" aria-hidden="true"><Target size={18} /></span>
      <span className="chat-card-ref-kicker">Opened in canvas</span>
      <span className="chat-card-ref-title">{`Exam setup · ${courseTitle}`}</span>
      <span className="chat-card-ref-meta">Waiting for your OK</span>
    </button>
  )
}

export const CANVAS_TITLE_ID = "chat-canvas-title"

interface SetupCanvasProps {
  card: SetupCard
  courseTitle: string
  draft: SetupDraft
  busy: boolean
  notice: string | null
  /** True when the proposed date matches the course's own exam date. */
  examFromCourse: boolean
  onDraft: (draft: SetupDraft) => void
  onConfirm: () => void
  onDismiss: () => void
  /** Narrow windows: the canvas is a bottom sheet the learner can minimise. */
  collapsed?: boolean
  onToggle?: () => void
}

/** Stateless so every state renders in tests; ChatPane owns the draft. */
export function SetupCanvas({ card, courseTitle, draft, busy, notice, examFromCourse, onDraft, onConfirm, onDismiss, collapsed = false, onToggle }: SetupCanvasProps) {
  const id = useId()
  const target = /^\d{1,3}$/.test(draft.target) ? Number(draft.target) : 0
  const submit = (event: SyntheticEvent) => {
    event.preventDefault()
    onConfirm()
  }
  const setPreparedness = (n: number) => { onDraft({ ...draft, preparedness: Math.min(5, Math.max(1, n)) }) }
  // One tab stop for the radiogroup; arrows move the choice, as native radios do.
  const onScaleKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key]
    if (step === undefined) return
    event.preventDefault()
    const next = Math.min(5, Math.max(1, draft.preparedness + step))
    setPreparedness(next)
    const radios = event.currentTarget.querySelectorAll<HTMLButtonElement>("[role=radio]")
    radios[next - 1]?.focus()
  }
  const setHours = (hours: number) => { onDraft({ ...draft, hours: Math.min(HOURS_MAX, Math.max(HOURS_MIN, hours)) }) }
  const toggleLabel = collapsed ? "Expand setup" : "Minimise setup"
  return (
    <section className="setup" aria-labelledby={CANVAS_TITLE_ID} data-collapsed={collapsed || undefined} data-card={card.id}>
      {onToggle ? (
        <button type="button" className="setup-grab" onClick={onToggle} aria-expanded={!collapsed} aria-label={toggleLabel}>
          <span className="setup-grab-bar" aria-hidden="true" />
        </button>
      ) : null}
      <header className="setup-head">
        <span className="setup-tile" aria-hidden="true"><Target size={20} /></span>
        <div className="setup-titles">
          <p className="setup-kicker">Exam setup</p>
          <h2 id={CANVAS_TITLE_ID} className="setup-title" tabIndex={-1} title={`Set up ${courseTitle}`}>{`Set up ${courseTitle}`}</h2>
        </div>
        <span className="setup-status">Needs your OK</span>
      </header>
      <div className="setup-scroll">
        <p className="setup-lede">Your study agent filled this in. Change anything that's off; nothing is saved until you confirm.</p>
        <form id={`${id}-form`} className="setup-form" onSubmit={submit}>
          <fieldset className="setup-fields" disabled={busy}>
            <div className="setup-field" role="group" aria-labelledby={`${id}-course-l`}>
              <span className="setup-label" id={`${id}-course-l`}>Course</span>
              <p className="setup-static">{courseTitle}</p>
            </div>
            <div className="setup-field">
              <div className="setup-field-head">
                <label htmlFor={`${id}-exam`}>Exam date</label>
                <span className="setup-hint">{examFromCourse ? "From your course" : "Suggested by your study agent"}</span>
              </div>
              <input id={`${id}-exam`} className="setup-control" type="date" value={draft.examDate} onChange={(event) => { onDraft({ ...draft, examDate: event.target.value }) }} />
            </div>
            <div className="setup-field">
              <div className="setup-field-head">
                <span className="setup-label" id={`${id}-prep`}>How ready do you feel?</span>
                <span className="setup-hint">The diagnostic measures the real number</span>
              </div>
              <div className="setup-scale" role="radiogroup" aria-labelledby={`${id}-prep`} onKeyDown={onScaleKey}>
                {PREPAREDNESS.map((label, i) => {
                  const n = i + 1
                  const checked = draft.preparedness === n
                  return (
                    <button key={label} type="button" role="radio" aria-checked={checked} tabIndex={checked ? 0 : -1} className="setup-scale-opt" onClick={() => { setPreparedness(n) }}>
                      <span className="setup-scale-n">{n}</span>
                      <span className="setup-scale-l">{label}</span>
                    </button>
                  )
                })}
              </div>
            </div>
            <div className="setup-row2">
              <div className="setup-field">
                <label htmlFor={`${id}-target`}>Target score</label>
                <div className="setup-control setup-target">
                  <input id={`${id}-target`} inputMode="numeric" autoComplete="off" aria-describedby={`${id}-grade`} value={draft.target}
                    onChange={(event) => { onDraft({ ...draft, target: event.target.value.replace(/\D/g, "").slice(0, 3) }) }} />
                  <span className="setup-target-pct" aria-hidden="true">%</span>
                  <output className="setup-target-grade" id={`${id}-grade`} aria-live="polite">{`Grade ${gradeFor(target)}`}</output>
                </div>
              </div>
              <div className="setup-field">
                <span className="setup-label" id={`${id}-hours`}>Hours per week</span>
                <div className="setup-control setup-stepper" role="group" aria-labelledby={`${id}-hours`}>
                  <button type="button" aria-label="Fewer hours" disabled={draft.hours <= HOURS_MIN} onClick={() => { setHours(draft.hours - 1) }}>−</button>
                  <output aria-live="polite"><strong>{draft.hours}</strong>{" h"}</output>
                  <button type="button" aria-label="More hours" disabled={draft.hours >= HOURS_MAX} onClick={() => { setHours(draft.hours + 1) }}>+</button>
                </div>
              </div>
            </div>
          </fieldset>
        </form>
      </div>
      {notice ? <p className="setup-notice" role="alert">{notice}</p> : null}
      <footer className="setup-actions">
        <button type="button" className="setup-secondary" disabled={busy} onClick={onDismiss}>Dismiss</button>
        <button type="submit" form={`${id}-form`} className="setup-primary" disabled={busy}>Confirm</button>
      </footer>
    </section>
  )
}

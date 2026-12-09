import { CalendarDays, CircleCheck, CircleDashed, Clock, Gauge, Play, Target, UserCheck } from "lucide-react"
import type { PlanCard, PlanTopic, PlanView } from "./host"
import { CANVAS_TITLE_ID } from "./setup-card"

// K-006: the plan card opens in the canvas. It shows where the learner stands (measured, their own rating, the
// target), mastery per topic and this week's plan, all read from plan_view. The card is only shown: nothing to confirm.

export type GapTone = "gap" | "on-target" | "unmeasured"

/** The status pill: points still to go, on target, or nothing measured yet. */
export function gapPill(gapPoints: number | null): { tone: GapTone; text: string } {
  if (gapPoints === null) return { tone: "unmeasured", text: "Not measured yet" }
  if (gapPoints > 0) return { tone: "gap", text: `${String(gapPoints)} pts to target` }
  return { tone: "on-target", text: "On target" }
}

/** The goal header's readiness text: "48% of 70%", or null (the header then says "Not measured yet"). */
export function readinessText(view: PlanView | null): string | null {
  if (!view || view.measuredPercent === null) return null
  return `${String(view.measuredPercent)}% of ${String(view.targetPercent)}%`
}

/** The thread row's meta line. */
export function planRefMeta(view: PlanView | null): string {
  if (!view) return "Readiness and plan"
  const measured = view.measuredPercent === null ? "Not measured yet" : `Measured ${String(view.measuredPercent)}%`
  return `Readiness and plan · ${measured} · target ${String(view.targetPercent)}%`
}

/** Bars are drawn from stepped data attributes (no inline style): a percent rounded to the nearest 5, kept in 0..100. */
export function barStep(percent: number): number {
  return Math.min(100, Math.max(0, Math.round(percent / 5) * 5))
}

const MASTERY_ORDER = ["unknown", "introduced", "developing", "proficient", "mastered"] as const
export const METER_STEPS = 4

/** Where a mastery label sits on the 4-step meter: 0 for unknown or an unrecognised label, 4 for mastered. */
export function masteryStep(mastery: string): number {
  const i = MASTERY_ORDER.findIndex((m) => m === mastery.trim().toLowerCase())
  return i < 0 ? 0 : i
}

const capitalise = (text: string) => (text === "" ? text : `${text.charAt(0).toUpperCase()}${text.slice(1)}`)

/** "45 min", "1 h", "2 h 30 min". */
export function minutesText(minutes: number): string {
  const whole = Math.max(0, Math.round(minutes))
  const h = Math.floor(whole / 60)
  const m = whole % 60
  if (h === 0) return `${String(m)} min`
  return m === 0 ? `${String(h)} h` : `${String(h)} h ${String(m)} min`
}

/** A plan card in the thread: one row that opens the canvas. */
export function PlanRef({ view, onOpen }: { view: PlanView | null; onOpen: () => void }) {
  return (
    <button type="button" className="chat-card-ref plan-ref" onClick={onOpen}>
      <span className="chat-card-ref-icon" aria-hidden="true"><Gauge size={18} /></span>
      <span className="chat-card-ref-kicker">Opened in canvas</span>
      <span className="chat-card-ref-title">{planRefMeta(view)}</span>
    </button>
  )
}

function PillIcon({ tone }: { tone: GapTone }) {
  if (tone === "on-target") return <CircleCheck aria-hidden="true" size={14} />
  if (tone === "gap") return <Target aria-hidden="true" size={14} />
  return <CircleDashed aria-hidden="true" size={14} />
}

function TopicRow({ topic }: { topic: PlanTopic }) {
  const step = masteryStep(topic.mastery)
  const label = topic.mastery.trim().toLowerCase() === "unknown" ? "Not tested" : capitalise(topic.mastery)
  return (
    <li className="plan-topic" data-mastery={step}>
      <span className="plan-topic-name">{topic.name}</span>
      <span className="plan-topic-weight">{`${String(topic.weightPercent)}% of exam`}</span>
      <span className="plan-meter" role="meter" aria-label={`${topic.name} mastery`} aria-valuemin={0} aria-valuemax={METER_STEPS} aria-valuenow={step} aria-valuetext={label}>
        {Array.from({ length: METER_STEPS }, (_, i) => <span key={i} className="plan-meter-seg" data-on={i < step || undefined} />)}
      </span>
      <span className="plan-topic-mastery">{label}</span>
    </li>
  )
}

function Hero({ view }: { view: PlanView }) {
  const measured = view.measuredPercent
  const gap = view.gapPoints
  return (
    <div className="setup-form plan-hero">
      <p className="plan-hero-label">Measured readiness</p>
      <p className="plan-headline">
        <span className="plan-measured" data-measured={measured !== null || undefined}>{view.measuredLabel}</span>
        <span className="plan-verdict">{view.verdict}</span>
      </p>
      <div className="plan-bar" aria-hidden="true" data-measured-step={measured === null ? undefined : barStep(measured)} data-target-step={barStep(view.targetPercent)}>
        <span className="plan-bar-target-label">{`Target ${String(view.targetPercent)}%`}</span>
        <span className="plan-bar-gap" />
        <span className="plan-bar-fill" />
        <span className="plan-bar-target" />
      </div>
      <dl className="plan-compare">
        <div className="plan-compare-row" data-kind="measured">
          <dt>Measured</dt>
          <dd>{view.grade === null ? view.measuredLabel : `${view.measuredLabel} · ${view.grade}`}</dd>
        </div>
        <div className="plan-compare-row" data-kind="self">
          <dt>Your rating</dt>
          <dd>{view.selfRated ? view.selfRated.label : "Not rated"}</dd>
        </div>
        <div className="plan-compare-row" data-kind="target">
          <dt>Target</dt>
          <dd>{`${String(view.targetPercent)}% · ${view.targetGrade}`}</dd>
        </div>
      </dl>
      {gap !== null ? <p className="plan-gap">{gap > 0 ? `${String(gap)} points below your target` : "You are at your target"}</p> : null}
      {view.selfRatingNote ? <p className="plan-self-note"><UserCheck aria-hidden="true" size={16} />{view.selfRatingNote}</p> : null}
    </div>
  )
}

function Week({ view }: { view: PlanView }) {
  let content
  if (view.hoursPerWeek === null) content = <p className="plan-empty">Set your hours per week to get a plan</p>
  else if (view.plan.length === 0) content = <p className="plan-empty">No sessions planned this week</p>
  else content = (
    <>
      <ol className="plan-week">
        {view.plan.map((item, i) => (
          // The first row is the next session, the one "Start today's session" opens.
          <li key={i} className="plan-item" data-next={i === 0 || undefined}>
            <span className="plan-item-day">{item.dayLabel}</span>
            <span className="plan-item-body">
              <span className="plan-item-task"><span className="plan-item-topic">{item.topic}</span>{item.task}</span>
              <span className="plan-item-minutes"><Clock aria-hidden="true" size={13} />{minutesText(item.minutes)}</span>
            </span>
          </li>
        ))}
      </ol>
      <p className="plan-total">{`Total ${minutesText(view.totalMinutes)} of ${String(view.hoursPerWeek)} h a week · ${String(view.plan.length)} ${view.plan.length === 1 ? "session" : "sessions"}`}</p>
    </>
  )
  return (
    <section className="setup-form plan-section plan-week-section" aria-label="This week">
      <div className="plan-section-head">
        <p className="setup-label plan-section-title"><CalendarDays aria-hidden="true" size={18} />This week</p>
        {view.daysLeft !== null ? <p className="plan-days">{`${String(view.daysLeft)} days to the exam`}</p> : null}
      </div>
      {content}
    </section>
  )
}

interface PlanCanvasProps {
  card: PlanCard
  courseTitle: string
  /** plan_view for this course; null while it loads. */
  view: PlanView | null
  notice: string | null
  onClose: () => void
  /** Calls start_today; the button is disabled without it. */
  onStartToday?: (() => void) | undefined
  busy?: boolean
  collapsed?: boolean
  onToggle?: () => void
}

/** Stateless so every state renders in tests; ChatPane loads plan_view. Reuses the setup canvas shell. */
export function PlanCanvas({ card, courseTitle, view, notice, onClose, onStartToday, busy = false, collapsed = false, onToggle }: PlanCanvasProps) {
  const pill = gapPill(view ? view.gapPoints : null)
  const toggleLabel = collapsed ? "Expand plan" : "Minimise plan"
  return (
    <section className="setup plan" aria-labelledby={CANVAS_TITLE_ID} data-collapsed={collapsed || undefined} data-card={card.id}>
      {onToggle ? (
        <button type="button" className="setup-grab" onClick={onToggle} aria-expanded={!collapsed} aria-label={toggleLabel}>
          <span className="setup-grab-bar" aria-hidden="true" />
        </button>
      ) : null}
      <header className="setup-head">
        <span className="plan-tile" aria-hidden="true"><Gauge size={20} /></span>
        <div className="setup-titles">
          <p className="setup-kicker">{`Readiness and plan · ${courseTitle}`}</p>
          <h2 id={CANVAS_TITLE_ID} className="setup-title" tabIndex={-1}>Where you stand</h2>
        </div>
        {view ? <span className="setup-status plan-pill" data-tone={pill.tone}><PillIcon tone={pill.tone} />{pill.text}</span> : null}
      </header>
      <div className="setup-scroll">
        {view ? (
          <div className="plan-grid">
            <Hero view={view} />
            <Week view={view} />
            <section className="setup-form plan-section plan-topics-section" aria-label="By topic">
              <div className="plan-section-head">
                <p className="setup-label plan-section-title">By topic</p>
                <p className="plan-scale">Not tested → Introduced → Developing → Proficient → Mastered</p>
              </div>
              {view.topics.length > 0
                ? <ul className="plan-topics">{view.topics.map((t) => <TopicRow key={t.name} topic={t} />)}</ul>
                : <p className="plan-empty">No topics yet</p>}
            </section>
          </div>
        ) : <p className="setup-lede">Loading your plan…</p>}
      </div>
      {notice ? <p className="setup-notice" role="alert">{notice}</p> : null}
      <footer className="setup-actions">
        <button type="button" className="setup-secondary" onClick={onClose}>Close</button>
        {/* K-007: start_today opens the next planned session in the canvas. */}
        <button type="button" className="setup-primary plan-start" disabled={busy || !onStartToday} onClick={onStartToday}>
          <Play aria-hidden="true" size={16} />Start today's session
        </button>
      </footer>
    </section>
  )
}

import { X } from "lucide-react"
import { useId } from "react"
import type { PlanTopic, PlanView } from "./host"
import { OpenRow, barStep } from "./setup-card"

// K-006: the plan opens in a panel beside the chat, from its row in the thread or from the top bar. It shows where the learner stands (measured, their own rating, the
// target), mastery per topic and this week's plan, all read from plan_view. Nothing here needs a confirm.

/** The thread row's meta line. */
export function planRefMeta(view: PlanView | null): string {
  if (!view) return "Readiness and this week"
  const measured = view.measuredPercent === null ? "Not measured yet" : `Measured ${String(view.measuredPercent)}%`
  return `${measured} · target ${String(view.targetPercent)}%`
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

/** A plan card in the thread: one row that opens the panel. */
export function PlanRef({ view, onOpen }: { view: PlanView | null; onOpen: () => void }) {
  return <OpenRow title="Your plan" meta={planRefMeta(view)} onOpen={onOpen} />
}

function TopicRow({ topic }: { topic: PlanTopic }) {
  const step = masteryStep(topic.mastery)
  const label = topic.mastery.trim().toLowerCase() === "unknown" ? "Not tested" : capitalise(topic.mastery)
  return (
    <li className="plan-row plan-topic" data-mastery={step}>
      <span className="plan-row-main">{topic.name}<span className="plan-row-sub">{`${String(topic.weightPercent)}% of exam`}</span></span>
      <span className="plan-row-side">
        <span className="plan-meter" role="meter" aria-label={`${topic.name} mastery`} aria-valuemin={0} aria-valuemax={METER_STEPS} aria-valuenow={step} aria-valuetext={label}>
          {Array.from({ length: METER_STEPS }, (_, i) => <span key={i} className="plan-meter-seg" data-on={i < step || undefined} />)}
        </span>
        <span className="plan-topic-mastery">{label}</span>
      </span>
    </li>
  )
}

function Hero({ view }: { view: PlanView }) {
  const measured = view.measuredPercent
  return (
    <div className="plan-hero">
      {measured === null ? null : <p className="plan-measured">{view.measuredLabel}</p>}
      <p className="plan-verdict">{view.verdict}</p>
      <div className="plan-bar" aria-hidden="true" data-measured-step={measured === null ? undefined : barStep(measured)} data-target-step={barStep(view.targetPercent)}>
        <span className="plan-bar-fill" />
        <span className="plan-bar-target" />
      </div>
      <p className="plan-target">{`Your target is ${String(view.targetPercent)}%.`}</p>
      <p className="plan-self">{view.selfRatingNote || (view.selfRated ? `You rated yourself “${view.selfRated.label}”.` : "You haven't rated yourself yet.")}</p>
    </div>
  )
}

function Week({ view }: { view: PlanView }) {
  let content
  if (view.hoursPerWeek === null) content = <p className="plan-empty">Set your hours per week to get a plan</p>
  else if (view.plan.length === 0) content = <p className="plan-empty">No sessions planned this week</p>
  else content = (
    <>
      <ol className="plan-list plan-week">
        {view.plan.map((item, i) => (
          // The first row is the next session, the one "Start today's session" opens.
          <li key={i} className="plan-row" data-next={i === 0 || undefined}>
            <span className="plan-row-main">{`${item.dayLabel}, ${item.topic}`}<span className="plan-row-sub">{item.task}</span></span>
            <span className="plan-row-side">{minutesText(item.minutes)}</span>
          </li>
        ))}
      </ol>
      <p className="plan-total">{`${minutesText(view.totalMinutes)} of your ${String(view.hoursPerWeek)} h a week`}</p>
    </>
  )
  return (
    <section className="plan-section" aria-label="This week">
      <div className="plan-section-head">
        <h3>This week</h3>
        {view.daysLeft !== null ? <p className="plan-days">{`${String(view.daysLeft)} days to the exam`}</p> : null}
      </div>
      {content}
    </section>
  )
}

interface PlanCanvasProps {
  /** plan_view for this course; null while it loads. */
  view: PlanView | null
  notice: string | null
  onClose: () => void
  /** Calls start_today; the button is disabled without it. */
  onStartToday?: (() => void) | undefined
  busy?: boolean
}

/** Stateless so every state renders in tests; ChatPane loads plan_view. */
export function PlanCanvas({ view, notice, onClose, onStartToday, busy = false }: PlanCanvasProps) {
  const titleId = useId()
  return (
    <section className="plan" aria-labelledby={titleId}>
      <header className="plan-head">
        <h2 id={titleId} data-card-title="" tabIndex={-1}>Your plan</h2>
        <button type="button" className="plan-close" aria-label="Close plan" title="Close plan" onClick={onClose}><X aria-hidden="true" size={18} /></button>
      </header>
      <div className="plan-scroll">
        {view ? (
          <>
            <Hero view={view} />
            <Week view={view} />
            <section className="plan-section" aria-label="Topics">
              <div className="plan-section-head"><h3>Topics</h3></div>
              {view.topics.length > 0
                ? <ul className="plan-list">{view.topics.map((t) => <TopicRow key={t.name} topic={t} />)}</ul>
                : <p className="plan-empty">No topics yet</p>}
            </section>
          </>
        ) : notice ? null : <p className="plan-empty">Loading your plan…</p>}
      </div>
      {notice ? <p className="setup-notice" role="alert">{notice}</p> : null}
      <footer className="plan-foot">
        {/* K-007: start_today opens the next planned session in the conversation. */}
        <button type="button" className="setup-primary plan-start" disabled={busy || !onStartToday} onClick={onStartToday}>Start today's session</button>
      </footer>
    </section>
  )
}

import type { PlanPick } from "@tutorio/core";
import { startExamPlanSession } from "../exam-actions";

export function ExamPlanCard({ pick }: { pick: PlanPick }) {
  return <section className="highlight-card today-start" aria-labelledby="exam-plan-heading" data-testid="exam-plan-card">
    <div className="today-kicker"><span className="highlight-kicker">Start here</span><span className="mint-badge">{pick.code}</span></div>
    <h2 id="exam-plan-heading">{pick.conceptName}</h2>
    <p>{pick.reason}</p>
    <form action={startExamPlanSession.bind(null, pick.moduleId, pick.conceptId)}><button className="btn btn-accent" type="submit">Start {pick.code}</button></form>
  </section>;
}

import type { PlanPick } from "@tutorio/core";
import { StudyButton } from "../../semester/[moduleId]/_backend/map-controls";

export function ExamPlanCard({ pick }: { pick: PlanPick }) {
  return (
    <section className="highlight-card today-start exam-plan" aria-labelledby="exam-plan-heading" data-testid="exam-plan-card">
      <div className="today-kicker">
        <span className="highlight-kicker">Start here</span>
        <span className="mint-badge">Exam priority</span>
      </div>
      <h2 id="exam-plan-heading">{pick.conceptName}</h2>
      <p>{pick.reason}</p>
      <StudyButton moduleId={pick.moduleId} conceptId={pick.conceptId} title={pick.conceptName} label="Start study session" accent />
    </section>
  );
}

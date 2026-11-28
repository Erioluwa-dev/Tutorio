import { daysUntilExam } from "@tutorio/core";
import { listExamProposals, listExams } from "@tutorio/db";
import Link from "next/link";
import { confirmProposal, saveManualExam } from "../exams-actions";

function daysLeft(date: Date): string {
  const days = daysUntilExam(date, new Date());
  return days < 0 ? "exam passed" : days === 0 ? "exam today" : `${String(days)} ${days === 1 ? "day" : "days"} left`;
}

export async function ExamDates({ userId, modules, error, returnTo = "/semester" }: { userId: string; modules: readonly { id: string; code: string }[]; error?: boolean; returnTo?: "/semester" | "/semester/exams" }) {
  const [active, proposals] = await Promise.all([listExamsFor(userId), listExamProposalsFor(userId)]);
  const enrolled = new Set(modules.map((m) => m.id));
  const examByModule = new Map(active.filter((x) => enrolled.has(x.module.id)).map((x) => [x.module.id, x]));
  const proposalRows = proposals.filter((x) => enrolled.has(x.module.id));
  return (
    <section className="panel exam-dates-panel" aria-labelledby="exam-dates-heading">
      <h2 id="exam-dates-heading">Exam dates</h2>
      <p>Dates from timetables stay suggestions until you confirm them. Saving a date replaces your current date for that course.</p>
      {error && <p role="alert">That date could not be saved. Check the date is valid and within the next year, then try again.</p>}
      {proposalRows.length > 0 && <div><h3>Timetable suggestions</h3><ul>{proposalRows.map(({ proposal, module }) => (
        <li key={proposal.id}><strong>{module.code}</strong>: {proposal.examAt.toLocaleString("en-NG", { timeZone: "Africa/Lagos", dateStyle: "medium", timeStyle: "short" })}{proposal.venue ? ` · ${proposal.venue}` : ""} — <form action={confirmProposal}><input type="hidden" name="proposalId" value={proposal.id} /><input type="hidden" name="returnTo" value={returnTo} /><label>Date <input type="date" name="date" required defaultValue={new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos", year: "numeric", month: "2-digit", day: "2-digit" }).format(proposal.examAt)} /></label><label>Time <input type="time" name="time" required defaultValue={new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Lagos", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(proposal.examAt)} /></label><label>Format <input name="format" maxLength={40} defaultValue={proposal.format ?? ""} /></label><button className="btn btn-secondary" type="submit">Confirm this date</button></form></li>
      ))}</ul></div>}
      <h3>My confirmed dates</h3>
      <ul>{modules.map(({ id, code }) => {
        const current = examByModule.get(id);
        const value = current?.exam.examAt;
        const date = value ? new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos", year: "numeric", month: "2-digit", day: "2-digit" }).format(value) : "";
        const time = value ? new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Lagos", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(value) : "09:00";
        return <li key={id}><strong>{code}</strong>{current && <span> — {current.exam.examAt.toLocaleString("en-NG", { timeZone: "Africa/Lagos", dateStyle: "medium", timeStyle: "short" })} · {daysLeft(current.exam.examAt)}</span>} <Link className="btn btn-secondary" href={`/semester/${encodeURIComponent(id)}/mock`}>Start mock</Link>
          <form action={saveManualExam}><input type="hidden" name="moduleId" value={id} /><input type="hidden" name="returnTo" value={returnTo} /><label>Date <input type="date" name="date" required defaultValue={date} /></label><label>Time <input type="time" name="time" defaultValue={time} /></label><label>Format <input name="format" maxLength={40} defaultValue={current?.exam.format ?? ""} /></label><button className="btn btn-primary" type="submit">{current ? "Replace date" : "Save date"}</button></form>
        </li>;
      })}</ul>
    </section>
  );
}

async function listExamsFor(userId: string) { const { getDb } = await import("@/lib/server"); return listExams(getDb(), userId); }
async function listExamProposalsFor(userId: string) { const { getDb } = await import("@/lib/server"); return listExamProposals(getDb(), userId); }

import Link from "next/link";
import type { listTeacherGrants } from "@tutorio/db";
import { ReviewTime } from "../../keys/_backend/queue";
import { TeacherGrantForm, TeacherRevokeForm } from "./forms";

export function Teachers({ grants, institutions }: { grants: Awaited<ReturnType<typeof listTeacherGrants>>; institutions: string[] }) {
  return (
    <>
      <nav aria-label="Admin review"><Link className="btn btn-secondary btn-sm" href="/admin">Admin queue</Link>{" "}<Link className="btn btn-secondary btn-sm" href="/admin/keys">Answer key review</Link></nav>
      <h1>Teachers</h1>
      <section className="panel" aria-labelledby="grant-teacher">
        <h2 id="grant-teacher">Grant teacher access</h2>
        <TeacherGrantForm institutions={institutions} />
      </section>
      <section className="panel" aria-labelledby="teacher-grants">
        <h2 id="teacher-grants">Teacher grants</h2>
        {grants.length === 0 ? <p>No teacher grants have been recorded.</p> : (
          <ul>
            {grants.map((grant) => (
              <li key={grant.id} className="panel">
                <h3 style={{ overflowWrap: "anywhere" }}>{grant.email}</h3>
                <p>{grant.institution} · {grant.moduleCodes === null ? "Every module" : grant.moduleCodes.join(", ")}</p>
                <p className="help">Granted by {grant.grantedBy} · <ReviewTime date={grant.grantedAt} /></p>
                {grant.revokedAt === null ? <TeacherRevokeForm grantId={grant.id} email={grant.email} /> :
                  <p className="help">Revoked by {grant.revokedBy} · <ReviewTime date={grant.revokedAt} /></p>}
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}

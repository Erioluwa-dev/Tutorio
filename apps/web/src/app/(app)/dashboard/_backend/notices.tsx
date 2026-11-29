import { dismissStudentNotice, listUnreadNotices } from "@tutorio/db";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { getAuth, getDb } from "@/lib/server";

type Notice = Pick<Awaited<ReturnType<typeof listUnreadNotices>>[number], "id" | "kind" | "payload">;

async function dismissNotice(id: string) {
  "use server";
  const session = await getAuth().api.getSession({ headers: await headers() });
  if (session === null) return;
  await dismissStudentNotice(getDb(), session.user.id, id, new Date());
  revalidatePath("/dashboard");
}

export function NoticeList({ notices }: { notices: readonly Notice[] }) {
  if (notices.length === 0) return null;

  return (
    <section className="panel stack" aria-labelledby="progress-updates-heading" data-testid="progress-updates">
      <h2 id="progress-updates-heading">Progress updates</h2>
      <ul className="plain stack">
        {notices.map(({ id, kind, payload }) => {
          const subject = payload.question === "a question you attempted"
            ? payload.question
            : `a question you attempted (${payload.question})`;
          const changes = payload.concepts.filter(({ from, to }) => from !== to);
          return (
            <li key={id} className="stack" data-testid="progress-update">
              <p>{kind === "question_retired" ? `We retired ${subject}.` : `We corrected the answer to ${subject}.`}</p>
              {changes.length === 0 ? (
                <p className="help">Your progress did not change.</p>
              ) : changes.map(({ name, from, to }, index) => (
                <p key={index} className="help">Your progress on {name} changed from {from} to {to}.</p>
              ))}
              <form action={dismissNotice.bind(null, id)}>
                <button type="submit" className="btn btn-quiet">Dismiss</button>
              </form>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export async function ProgressNotices({ userId }: { userId: string }) {
  try {
    const notices = await listUnreadNotices(getDb(), userId, 20);
    return <NoticeList notices={notices} />;
  } catch {
    return null;
  }
}

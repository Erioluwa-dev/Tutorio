import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { adminOverview, getActiveTeacherRole, getThinkingLevel, listEnrolments } from "@tutorio/db";
import type { Dashboard } from "@tutorio/learning";
import { isAdmin } from "@/lib/admin";
import { getAuth, getDb, getLearning } from "@/lib/server";
import { parseTzOffset, TZ_COOKIE } from "../_components/timezone";
import { courseProgress, MeView, openQueueItems, type ModuleProgress } from "./me-view";
import "./me.css";

export const dynamic = "force-dynamic";

const DAY_MS = 24 * 60 * 60 * 1000;

export default async function SettingsPage() {
  // Re-checked here: layouts don't re-render on every navigation, so the page must not rely on them.
  const session = await getAuth().api.getSession({ headers: await headers() });
  if (!session) redirect("/sign-in");
  const userId = session.user.id;
  const admin = isAdmin(session.user.email, process.env);
  const tzOffset = parseTzOffset((await cookies()).get(TZ_COOKIE)?.value);
  const db = getDb();

  const [dashboard, enrolments, overview, teacher, thinkingLevel] = await Promise.all([
    getLearning()
      .getDashboard(userId, tzOffset)
      .catch((e: unknown): Dashboard | null => {
        // Logged without student data; the page says progress could not load and keeps every setting usable.
        console.error(JSON.stringify({ event: "me.progress_load_failed", message: e instanceof Error ? e.message : "unknown" }));
        return null;
      }),
    listEnrolments(db, userId),
    admin ? adminOverview(db, new Date(Date.now() - DAY_MS)) : Promise.resolve(null),
    admin ? Promise.resolve(null) : getActiveTeacherRole(db, userId),
    getThinkingLevel(db, userId),
  ]);
  const modules: ModuleProgress[] = enrolments.map((e) => ({ moduleId: e.module.id, code: e.module.code, title: e.module.title }));

  return (
    <MeView
      user={{ name: session.user.name, email: session.user.email }}
      progress={dashboard === null ? null : { streak: dashboard.progress.streak, courses: courseProgress(dashboard.courses) }}
      modules={modules}
      adminOpenItems={overview === null ? null : openQueueItems(overview)}
      thinkingLevel={thinkingLevel}
      showKeyReview={teacher !== null}
    />
  );
}

import { getModuleForUser } from "@tutorio/db";
import { headers } from "next/headers";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getAuth, getDb, getModuleSheets } from "@/lib/server";
import { SheetView } from "./_backend/sheet-view";
import { parseOutlineTopic } from "./outline-topic";
import "./sheets.css";

export const maxDuration = 120;

export default async function ModuleNotesPage({
  params, searchParams,
}: {
  params: Promise<{ moduleId: string }>;
  searchParams: Promise<{ topic?: string | string[] }>;
}) {
  const session = await getAuth().api.getSession({ headers: await headers() });
  if (session === null) redirect("/sign-in");
  const { moduleId } = await params;
  const topic = parseOutlineTopic((await searchParams).topic);
  if (topic === undefined) notFound();
  const [mod, sheet] = await Promise.all([
    getModuleForUser(getDb(), session.user.id, moduleId),
    getModuleSheets().getSheet(session.user.id, moduleId, topic),
  ]);
  if (mod === null || !sheet.ok) notFound();
  const parent = "/semester/" + encodeURIComponent(moduleId);
  const route = parent + "/notes";
  const query = topic === null ? "" : "?topic=" + String(topic);
  const defaultTitle = topic === null ? mod.title + " summary sheet" : (mod.topics[topic - 1] ?? "Topic") + " revision sheet";

  return (
    <div className="module-sheets">
      <Link className="btn btn-quiet" href={parent}>Back to {mod.title}</Link>
      <h1>{sheet.value?.content.title ?? defaultTitle}</h1>
      <nav aria-label="Study sheets">
        <ul className="module-sheet-links">
          <li><Link className="btn btn-quiet btn-sm" href={route} aria-current={topic === null ? "page" : undefined}>Summary sheet</Link></li>
          {mod.topics.map((name, i) => (
            <li key={i}>
              <Link className="btn btn-quiet btn-sm" href={route + "?topic=" + String(i + 1)} aria-current={topic === i + 1 ? "page" : undefined}>{name}</Link>
            </li>
          ))}
        </ul>
      </nav>
      <SheetView moduleId={moduleId} topic={topic} view={sheet.value} exportUrl={route + "/sheet.md" + query} />
    </div>
  );
}

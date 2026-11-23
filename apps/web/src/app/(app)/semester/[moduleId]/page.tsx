import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { MATERIAL_KINDS, MATERIAL_KIND_LABELS } from "@tutorio/core";
import { getModule } from "@tutorio/db";
import { ALLOWED_MIME_TYPES, UPLOAD_NOTICE, type MaterialView } from "@tutorio/learning";
import { unitsLabel } from "@/lib/semester-actions";
import { getAuth, getDb, getMaterials } from "@/lib/server";
import { UploadForm } from "../../_components/material-forms";
import { MaterialItem } from "../../_components/material-item";
import { Breadcrumbs } from "../../_components/page-chrome";
import { EnrolToggleForm } from "../../_components/semester-forms";
import { deleteModuleMaterialAction, uploadModuleMaterialAction } from "./actions";
import { ModuleSections } from "./_backend/module-sections";

export const dynamic = "force-dynamic";
// Uploads are read inside the request (extraction, then model calls for scans and photos).
export const maxDuration = 120;

/**
 * A module's materials. Enrolled students can add files; a student who left keeps read-only access to their own files
 * (see, download, delete). Anyone else gets not-found, as if the page did not exist.
 */
export default async function ModuleMaterialsPage({ params }: { params: Promise<{ moduleId: string }> }) {
  const { moduleId } = await params;
  // Re-checked here: layouts don't re-render on every navigation, so the page must not rely on them.
  const session = await getAuth().api.getSession({ headers: await headers() });
  if (!session) redirect("/sign-in");
  const uploads = await getMaterials().listModuleMaterials(session.user.id, moduleId);
  const mod = uploads === null ? null : await getModule(getDb(), moduleId);
  if (uploads === null || mod === null) notFound();
  const enrolled = await getMaterials().isEnrolled(session.user.id, moduleId);

  const groups = MATERIAL_KINDS.map((kind) => ({ kind, items: uploads.filter((u: MaterialView) => u.kind === kind) })).filter((g) => g.items.length > 0);

  return (
    <>
      <Breadcrumbs items={[{ label: "Dashboard", href: "/dashboard" }, { label: "My semester", href: "/semester" }, { label: mod.code }]} />
      <p className="eyebrow">
        <span className="module-code">{mod.code}</span> · {unitsLabel(mod.units)}
        {mod.kind !== null && ` · ${mod.kind === "compulsory" ? "Compulsory" : "Elective"}`}
      </p>
      <h1>{mod.title}</h1>
      {mod.topics.length === 0 ? (
        <p className="muted">Course outline not available yet</p>
      ) : (
        <details className="module-topics">
          <summary>
            Topics <span className="muted">({String(mod.topics.length)})</span>
          </summary>
          <ul>
            {mod.topics.map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ul>
        </details>
      )}

      {enrolled && <ModuleSections moduleId={moduleId} userId={session.user.id} />}

      {enrolled ? (
        <>
          <h2>Add a file</h2>
          <p>Upload lecture notes, the course outline, past papers, mark schemes, assignments or the timetable for {mod.code}. They stay private to you.</p>
          <UploadForm action={uploadModuleMaterialAction.bind(null, moduleId)} notice={UPLOAD_NOTICE} accept={ALLOWED_MIME_TYPES.join(",")} />
        </>
      ) : (
        <section className="panel" aria-labelledby="not-enrolled">
          <h2 id="not-enrolled">Not enrolled</h2>
          <p>You&apos;re not enrolled in this course. Enrol again to add files.</p>
          <EnrolToggleForm moduleId={moduleId} code={mod.code} enrolled={false} />
        </section>
      )}

      <h2>Your files</h2>
      {groups.length === 0 ? (
        <p>You haven&apos;t uploaded anything for {mod.code} yet.</p>
      ) : (
        groups.map((g) => (
          <section key={g.kind} aria-labelledby={`kind-${g.kind}`}>
            <h3 id={`kind-${g.kind}`}>
              {MATERIAL_KIND_LABELS[g.kind]} <span className="muted">({String(g.items.length)})</span>
            </h3>
            <ul className="plain">
              {g.items.map((u) => (
                <MaterialItem
                  key={u.id}
                  upload={u}
                  downloadHref={`/semester/${moduleId}/${u.id}/file`}
                  deleteAction={deleteModuleMaterialAction.bind(null, moduleId, u.id)}
                  showConceptLinks={false}
                  showKind={false}
                  headingLevel={4}
                />
              ))}
            </ul>
          </section>
        ))
      )}
    </>
  );
}

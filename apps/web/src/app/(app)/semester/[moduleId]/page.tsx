import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { MATERIAL_KINDS, MATERIAL_KIND_LABELS } from "@tutorio/core";
import { getModule } from "@tutorio/db";
import { ALLOWED_MIME_TYPES, UPLOAD_NOTICE, type MaterialView } from "@tutorio/learning";
import { unitsLabel } from "@/lib/semester-actions";
import { getAuth, getDb, getMaterials, getModules } from "@/lib/server";
import { UploadForm } from "../../_components/material-forms";
import { MaterialItem } from "../../_components/material-item";
import { ReadinessSummary, type ModuleReadiness } from "../../_components/readiness";
import { loadModuleReadiness } from "../../dashboard/_backend/semester-plan";
import { BackButton, Icon } from "../../_components/row-icons";
import { EnrolToggleForm } from "../../_components/semester-forms";
import { moduleSections } from "./_backend/sections";
import { MostTestedSection } from "./_backend/most-tested";
import { deleteModuleMaterialAction, makeModuleFlashcardsAction, makeModuleStudyPackAction, uploadModuleMaterialAction } from "./actions";
import { renderModuleSections } from "./module-sections";
import "./module.css";

export const dynamic = "force-dynamic";
// Uploads are read inside the request (extraction, then model calls for scans and photos).
export const maxDuration = 120;

/**
 * A module's page: its outline topics, the student's materials and the upload form. Enrolled students can add files; a
 * student who left keeps read-only access to their own files (see, download, delete). Anyone else gets not-found, as
 * if the page did not exist.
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
  const backend = await renderModuleSections(moduleSections, moduleId, session.user.id);
  let readiness: ModuleReadiness | null = null;
  if (enrolled) {
    try { readiness = await loadModuleReadiness(getDb(), getModules(), session.user.id, moduleId, new Date()); }
    catch (error) { console.error(JSON.stringify({ event: "module.readiness_failed", message: error instanceof Error ? error.message : "unknown" })); }
  }

  const groups = MATERIAL_KINDS.map((kind) => ({ kind, items: uploads.filter((u: MaterialView) => u.kind === kind) })).filter((g) => g.items.length > 0);
  const facts = [mod.code, unitsLabel(mod.units), ...(mod.kind === null ? [] : [mod.kind === "compulsory" ? "Compulsory" : "Elective"])].join(" · ");

  return (
    <div className="module-page">
      <header className="module-head">
        <BackButton href="/semester" label="Back to My semester" />
        <p className="module-facts">{facts}</p>
        <a href={`/semester/${moduleId}/flashcards`} className="btn btn-secondary btn-sm">
          Flashcards
        </a>
        {enrolled && (
          <a href="#upload" className="btn btn-secondary btn-sm">
            <Icon name="upload" />
            Upload
          </a>
        )}
      </header>
      <h1>{mod.title}</h1>
      {readiness !== null && <ReadinessSummary code={readiness.code} readiness={readiness.readiness} />}

      {!enrolled && (
        <section className="panel module-left" aria-labelledby="not-enrolled">
          <h2 id="not-enrolled">Not enrolled</h2>
          <p>You&apos;re not enrolled in this course. Enrol again to add files.</p>
          <EnrolToggleForm moduleId={moduleId} code={mod.code} enrolled={false} toggle={false} />
        </section>
      )}

      <MostTestedSection moduleId={moduleId} userId={session.user.id} />

      <section aria-labelledby="topics-heading">
        <h2 id="topics-heading">
          Topics{mod.topics.length > 0 && <span className="module-count"> ({String(mod.topics.length)})</span>}
        </h2>
        {mod.topics.length === 0 ? (
          <p className="muted">Course outline not available yet</p>
        ) : (
          <ol className="module-topic-list">
            {mod.topics.map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ol>
        )}
      </section>

      <section aria-labelledby="materials-heading">
        <h2 id="materials-heading">Your materials</h2>
        {groups.length === 0 && !enrolled ? null : (
          <ul className="module-tiles" aria-label="Your materials by kind">
            {groups.map((g) => (
              <li key={g.kind}>
                <a href={`#kind-${g.kind}`} className="row-link module-tile">
                  <span className="module-tile-title">{MATERIAL_KIND_LABELS[g.kind]}</span>
                  <span className="module-tile-meta">
                    {g.items.length} {g.items.length === 1 ? "file" : "files"}
                  </span>
                </a>
              </li>
            ))}
            {enrolled && (
              <li>
                <a href="#upload" className="row-link module-tile module-tile-add">
                  <span className="module-tile-title">
                    <Icon name="plus" className="module-tile-icon" /> Add a file
                  </span>
                  <span className="module-tile-meta">Notes, outline, past papers</span>
                </a>
              </li>
            )}
          </ul>
        )}
        {groups.length === 0 && <p>You haven&apos;t uploaded anything for {mod.code} yet.</p>}

        {enrolled && (
          <section id="upload" className="module-upload" aria-labelledby="upload-heading">
            <h3 id="upload-heading">Add a file</h3>
            <p className="help">
              Upload lecture notes, the course outline, past papers, mark schemes, assignments or the timetable for {mod.code}. They stay private to you.
            </p>
            <UploadForm action={uploadModuleMaterialAction.bind(null, moduleId)} notice={UPLOAD_NOTICE} accept={ALLOWED_MIME_TYPES.join(",")} />
          </section>
        )}

        {groups.map((g) => (
          <section key={g.kind} id={`kind-${g.kind}`} className="module-group" aria-labelledby={`kind-${g.kind}-heading`}>
            <h3 id={`kind-${g.kind}-heading`}>
              {MATERIAL_KIND_LABELS[g.kind]} <span className="module-count">({String(g.items.length)})</span>
            </h3>
            <ul className="material-list">
              {g.items.map((u) => (
                <MaterialItem
                  key={u.id}
                  upload={u}
                  downloadHref={`/semester/${moduleId}/${u.id}/file`}
                  deleteAction={deleteModuleMaterialAction.bind(null, moduleId, u.id)}
                  showConceptLinks={false}
                  showKind={false}
                  headingLevel={4}
                  flashcards={{ action: makeModuleFlashcardsAction.bind(null, moduleId, u.id), deckHref: `/semester/${moduleId}/flashcards` }}
                  studyPack={{ action: makeModuleStudyPackAction.bind(null, moduleId, u.id) }}
                />
              ))}
            </ul>
          </section>
        ))}
      </section>

      {backend}
    </div>
  );
}

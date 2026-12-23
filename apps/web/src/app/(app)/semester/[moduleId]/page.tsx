import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { MATERIAL_KINDS, MATERIAL_KIND_LABELS } from "@tutorio/core";
import { getModuleForUser, listOverlayConcepts } from "@tutorio/db";
import { ALLOWED_MIME_TYPES, MAX_DROP_FILES, UPLOAD_NOTICE, type MaterialView } from "@tutorio/learning";
import { unitsLabel } from "@/lib/semester-actions";
import { getAuth, getDb, getMaterials, getModules } from "@/lib/server";
import { AddClassSheet } from "../../_components/add-class-sheet";
import { DeleteCourseControl } from "../../_components/custom-module-forms";
import { DropItem } from "../../_components/drop-item";
import { UploadForm } from "../../_components/material-forms";
import { MaterialItem } from "../../_components/material-item";
import { ReadinessSummary, type ModuleReadiness } from "../../_components/readiness";
import { loadModuleReadiness } from "../../dashboard/_backend/semester-plan";
import { BackButton, Icon } from "../../_components/row-icons";
import { EnrolToggleForm } from "../../_components/semester-forms";
import { ExtraTopicsView } from "./_backend/extra-topics";
import { StudyButton } from "./_backend/map-controls";
import { moduleSections } from "./_backend/sections";
import { MostTestedSection } from "./_backend/most-tested";
import { addDropFileAction, addDropTextAction, createDropAction, deleteDropAction, deleteModuleMaterialAction, makeModuleFlashcardsAction, makeModuleStudyPackAction, rereadModuleMaterialAction, uploadModuleMaterialAction } from "./actions";
import { renderModuleSections } from "./module-sections";
import "./module.css";
import "../../_components/custom-module.css";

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
  const mod = uploads === null ? null : await getModuleForUser(getDb(), session.user.id, moduleId);
  if (uploads === null || mod === null) notFound();
  const drops = (await getMaterials().listDrops(session.user.id, moduleId)) ?? [];
  const extraTopics = await listOverlayConcepts(getDb(), session.user.id, moduleId);
  const enrolled = await getMaterials().isEnrolled(session.user.id, moduleId);
  const backend = await renderModuleSections(moduleSections, moduleId, session.user.id);
  let readiness: ModuleReadiness | null = null;
  if (enrolled) {
    try { readiness = await loadModuleReadiness(getDb(), getModules(), session.user.id, moduleId, new Date()); }
    catch (error) { console.error(JSON.stringify({ event: "module.readiness_failed", message: error instanceof Error ? error.message : "unknown" })); }
  }

  const groups = MATERIAL_KINDS.map((kind) => ({ kind, items: uploads.filter((u: MaterialView) => u.kind === kind) })).filter((g) => g.items.length > 0);
  // A course the student made: it starts with no topics, which come from the classes they add.
  const custom = mod.ownerUserId !== null;
  const emptyCustom = custom && mod.topics.length === 0 && drops.length === 0 && extraTopics.length === 0;
  const addClass = (
    <AddClassSheet
      today={new Date().toISOString().slice(0, 10)}
      maxFiles={MAX_DROP_FILES}
      actions={{
        create: createDropAction.bind(null, moduleId),
        addFile: addDropFileAction.bind(null, moduleId),
        addText: addDropTextAction.bind(null, moduleId),
      }}
    />
  );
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
      <h1>
        {mod.title}
        {custom && <span className="custom-course-badge">Your course</span>}
      </h1>
      {readiness !== null && <ReadinessSummary code={readiness.code} readiness={readiness.readiness} />}

      {emptyCustom && enrolled && (
        <section className="panel custom-course-empty" aria-labelledby="empty-custom-heading">
          <h2 id="empty-custom-heading">No topics yet</h2>
          <p>
            Add a class under <a href="#classes-heading">Your classes</a> to build this course&apos;s topics. Add pictures or notes from a lecture and we will turn them into a map you can study.
          </p>
        </section>
      )}

      {!enrolled && (
        <section className="panel module-left" aria-labelledby="not-enrolled">
          <h2 id="not-enrolled">Not enrolled</h2>
          <p>You&apos;re not enrolled in this course. Enrol again to add files.</p>
          <EnrolToggleForm moduleId={moduleId} code={mod.code} enrolled={false} toggle={false} />
        </section>
      )}

      <MostTestedSection moduleId={moduleId} userId={session.user.id} />

      {/* The outline comes from the catalogue; a student's own course has none, and its topics show in the course map instead. */}
      {!custom && (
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
      )}

      <section aria-labelledby="classes-heading">
        <h2 id="classes-heading">
          Your classes{drops.length > 0 && <span className="module-count"> ({String(drops.length)})</span>}
        </h2>
        {/* One sheet in one place: adding the first class ends the empty state, and a sheet rendered inside that panel would unmount mid-upload and lose its progress. */}
        {enrolled && addClass}
        {drops.length === 0 ? (
          <p className="muted">{enrolled ? `Add pictures or notes from a class in ${mod.code} and we will read them.` : "No classes added."}</p>
        ) : (
          <ul className="drop-list">
            {drops.map((d) => (
              <DropItem key={d.id} title={d.title} takenOn={d.takenOn} fileCount={d.fileCount} status={d.status} needsFiles={d.needsFiles} href={`/semester/${moduleId}/drops/${d.id}`} deleteAction={deleteDropAction.bind(null, moduleId, d.id)} />
            ))}
          </ul>
        )}
      </section>

      <ExtraTopicsView
        topics={extraTopics}
        study={(t) => <StudyButton moduleId={moduleId} conceptId={t.conceptId} title={t.name} label="Study" secondary overlay />}
      />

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
                  rereadAction={getMaterials().canReread(u) ? rereadModuleMaterialAction.bind(null, moduleId, u.id) : undefined}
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

      {custom && <DeleteCourseControl moduleId={moduleId} code={mod.code} />}
    </div>
  );
}

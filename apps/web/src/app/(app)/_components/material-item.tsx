import { MATERIAL_KIND_LABELS } from "@tutorio/core";
import { materialMessage, type MaterialView } from "@tutorio/learning";
import type { FormState } from "@/lib/form-state";
import { MakeFlashcardsButton, MakeStudyPackButton } from "./flashcard-forms";
import { DeleteButton, RereadButton } from "./material-forms";

const STATUS_LABEL = { processing: "Processing", ready: "Ready", failed: "Failed" } as const;

function size(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${String(Math.max(1, Math.round(bytes / 1024)))} KB`;
}

/** One uploaded file with its status, notes, download button and delete button. Shared by course and module pages. */
export function MaterialItem({
  upload: u,
  downloadHref,
  deleteAction,
  rereadAction,
  showConceptLinks,
  showKind,
  headingLevel = 3,
  flashcards,
  studyPack,
}: {
  upload: MaterialView;
  downloadHref: string;
  deleteAction: () => Promise<FormState>;
  /** Present only when the file can be read again (the service decides); it is bound to this upload. */
  rereadAction?: (() => Promise<FormState>) | undefined;
  /** Course uploads are linked to concepts; module uploads are not until a module has a concept map. */
  showConceptLinks: boolean;
  /** Off where uploads are already grouped under a heading for their kind. */
  showKind: boolean;
  /** The file name is a heading of this level. */
  headingLevel?: 3 | 4;
  /** "Make flashcards" for a ready file: the action that queues the job, and where the deck lives. */
  flashcards?: { action: () => Promise<FormState>; deckHref: string };
  /** "Make study pack" for a ready file: the action that queues notes, a quiz and flashcards as one job. */
  studyPack?: { action: () => Promise<FormState> };
}) {
  const Heading = headingLevel === 3 ? "h3" : "h4";
  return (
    <li className="material-item" data-status={u.status}>
      <Heading className="material-name">{u.fileName}</Heading>
      <p className="material-meta">
        <strong className="material-status">{STATUS_LABEL[u.status]}</strong>
        {showKind && <> &middot; <span className="tag">{MATERIAL_KIND_LABELS[u.kind]}</span></>} &middot; {size(u.sizeBytes)} &middot; {new Date(u.createdAt).toLocaleDateString("en-GB")}
      </p>
      {u.status === "ready" && (
        <p className="material-note">
          {u.chunkCount} {u.chunkCount === 1 ? "section" : "sections"} read
          {showConceptLinks ? `, ${String(u.mappedChunkCount)} linked to course concepts.` : "."}
          {u.noteCode !== null && ` ${materialMessage(u.noteCode)}`}
        </p>
      )}
      {u.status === "failed" && <p className="error">{materialMessage(u.noteCode ?? "processing_failed")}</p>}
      {u.status === "processing" && <p className="material-note">Still reading this file. Refresh in a moment.</p>}
      <div className="material-actions">
        {u.status === "ready" && (
          <a className="btn btn-secondary btn-sm" href={downloadHref} aria-label={`Download your original, ${u.fileName}`}>
            Download
          </a>
        )}
        {u.status === "ready" && flashcards !== undefined && <MakeFlashcardsButton action={flashcards.action} fileName={u.fileName} deckHref={flashcards.deckHref} />}
        {u.status === "ready" && studyPack !== undefined && <MakeStudyPackButton action={studyPack.action} fileName={u.fileName} {...(flashcards !== undefined && { deckHref: flashcards.deckHref })} />}
        {rereadAction !== undefined && <RereadButton action={rereadAction} fileName={u.fileName} />}
        <DeleteButton action={deleteAction} fileName={u.fileName} />
      </div>
    </li>
  );
}

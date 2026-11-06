import Link from "next/link";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { ALLOWED_MIME_TYPES, materialMessage, UPLOAD_NOTICE } from "@tutorio/learning";
import { getAuth, getLearning, getMaterials } from "@/lib/server";
import { DeleteButton } from "./delete-button";
import { UploadForm } from "./upload-form";

// Uploads are read inside the request (extraction, then model calls for scans and photos).
export const maxDuration = 120;

const STATUS_LABEL = { processing: "Processing", ready: "Ready", failed: "Failed" } as const;

function size(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${String(Math.max(1, Math.round(bytes / 1024)))} KB`;
}

export default async function MaterialsPage({ params }: { params: Promise<{ courseId: string }> }) {
  const { courseId } = await params;
  const session = await getAuth().api.getSession({ headers: await headers() });
  if (session === null) redirect("/sign-in");
  const course = await getLearning().getCourseProgress(session.user.id, courseId);
  const uploads = await getMaterials().listMaterials(session.user.id, courseId);
  if (course === null || uploads === null) notFound();

  return (
    <div>
      <p><Link href={`/courses/${courseId}`}>Back to {course.title}</Link></p>
      <h1>Your notes and materials</h1>
      <p>Upload class notes, a syllabus or past papers for {course.title}. They stay private to you.</p>
      <UploadForm courseId={courseId} notice={UPLOAD_NOTICE} accept={ALLOWED_MIME_TYPES.join(",")} />

      <h2>Uploaded files</h2>
      {uploads.length === 0 ? (
        <p>You haven&apos;t uploaded anything for this course yet.</p>
      ) : (
        <ul className="plain">
          {uploads.map((u) => (
            <li key={u.id}>
              <h3>{u.fileName}</h3>
              <p>
                <strong>{STATUS_LABEL[u.status]}</strong> &middot; {size(u.sizeBytes)} &middot; {new Date(u.createdAt).toLocaleDateString("en-GB")}
              </p>
              {u.status === "ready" && (
                <p>
                  {u.chunkCount} {u.chunkCount === 1 ? "section" : "sections"} read, {u.mappedChunkCount} linked to course concepts.
                  {u.noteCode !== null && ` ${materialMessage(u.noteCode)}`}
                </p>
              )}
              {u.status === "failed" && <p className="error">{materialMessage(u.noteCode ?? "processing_failed")}</p>}
              {u.status === "processing" && <p>Still reading this file. Refresh in a moment.</p>}
              {u.status === "ready" && (
                <p><a href={`/courses/${courseId}/materials/${u.id}/file`}>Download your original</a></p>
              )}
              <DeleteButton courseId={courseId} uploadId={u.id} fileName={u.fileName} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

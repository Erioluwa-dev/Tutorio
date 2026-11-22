import Link from "next/link";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { ALLOWED_MIME_TYPES, UPLOAD_NOTICE } from "@tutorio/learning";
import { getAuth, getLearning, getMaterials } from "@/lib/server";
import { UploadForm } from "../../../_components/material-forms";
import { MaterialItem } from "../../../_components/material-item";
import { deleteMaterialAction, uploadMaterialAction } from "./actions";

// Uploads are read inside the request (extraction, then model calls for scans and photos).
export const maxDuration = 120;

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
      <UploadForm action={uploadMaterialAction.bind(null, courseId)} notice={UPLOAD_NOTICE} accept={ALLOWED_MIME_TYPES.join(",")} />

      <h2>Uploaded files</h2>
      {uploads.length === 0 ? (
        <p>You haven&apos;t uploaded anything for this course yet.</p>
      ) : (
        <ul className="plain">
          {uploads.map((u) => (
            <MaterialItem
              key={u.id}
              upload={u}
              downloadHref={`/courses/${courseId}/materials/${u.id}/file`}
              deleteAction={deleteMaterialAction.bind(null, courseId, u.id)}
              showConceptLinks
              showKind
            />
          ))}
        </ul>
      )}
    </div>
  );
}

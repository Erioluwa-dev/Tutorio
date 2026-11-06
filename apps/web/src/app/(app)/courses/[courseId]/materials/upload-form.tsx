"use client";

import { useActionState } from "react";
import { initialFormState } from "@/lib/learning-actions";
import { uploadMaterialAction } from "./actions";

export function UploadForm({ courseId, notice, accept }: { courseId: string; notice: string; accept: string }) {
  const [state, action, pending] = useActionState(uploadMaterialAction.bind(null, courseId), initialFormState);
  return (
    <form action={action}>
      <p>{notice}</p>
      <p>
        <label>
          Choose a file (PDF, Word, PNG, JPEG, WebP or HEIC, up to 10 MB)
          <br />
          <input type="file" name="file" accept={accept} required />
        </label>
      </p>
      <button type="submit" disabled={pending}>
        {pending ? "Uploading and reading..." : "Upload"}
      </button>
      {pending && <p role="status">Reading your file. This can take up to a minute for scans and photos.</p>}
      {state.error && (
        <p role="alert" className="error">
          {state.error}
        </p>
      )}
    </form>
  );
}

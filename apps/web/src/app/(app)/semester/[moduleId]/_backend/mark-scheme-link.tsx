import { listMarkSchemeUploads, listOwnPapers, type OwnPaper } from "@tutorio/db";
import { linkMarkSchemeAction } from "@/lib/key-actions";
import { getDb } from "@/lib/server";

const paperName = (p: OwnPaper): string => p.label ?? (p.year !== null ? `${String(p.year)} paper${p.session !== null ? ` (${p.session})` : ""}` : "Past paper");

/**
 * Mark schemes on the course page (E-007): for each mark-scheme upload, "Which past paper is this for?" and, once it
 * has been read, how many of the paper's questions it answered. Plain markup; a form posts to a server action.
 */
export async function MarkSchemeLinkSection({ moduleId, userId }: { moduleId: string; userId: string }) {
  const db = getDb();
  const uploads = await listMarkSchemeUploads(db, userId, moduleId);
  if (uploads.length === 0) return null;
  const papers = await listOwnPapers(db, userId, moduleId);
  const byId = new Map(papers.map((p) => [p.id, p]));

  return (
    <div data-testid="mark-schemes">
      <h2 id="mark-schemes-heading">Mark schemes</h2>
      <ul className="plain">
        {uploads.map((u) => {
          const linked = u.link === null ? undefined : byId.get(u.link.paperId);
          return (
            <li key={u.uploadId}>
              <h3>{u.fileName}</h3>
              {u.link?.status === "matched" && (
                <p role="status">
                  Answers found for {u.link.matched} {u.link.matched === 1 ? "question" : "questions"}
                  {linked !== undefined && ` in ${paperName(linked)}`}.
                  {u.link.unmatched.length > 0 && ` ${String(u.link.unmatched.length)} not matched (${u.link.unmatched.slice(0, 10).join(", ")}${u.link.unmatched.length > 10 ? ", ..." : ""}).`}
                </p>
              )}
              {u.link?.status === "pending" && (
                <p role="status" className="muted">
                  {linked !== undefined && linked.status !== "confirmed" ? `We'll read it once you've checked and confirmed ${paperName(linked)}.` : "Reading the mark scheme..."}
                </p>
              )}
              {u.link?.status === "failed" && (
                <p role="status" className="error">
                  We couldn&apos;t read this mark scheme. You can choose the paper again to retry.
                </p>
              )}
              {papers.length === 0 ? (
                <p className="muted">Upload the past paper this mark scheme belongs to first.</p>
              ) : (
                <form action={linkMarkSchemeAction}>
                  <input type="hidden" name="uploadId" value={u.uploadId} />
                  <input type="hidden" name="moduleId" value={moduleId} />
                  <label>
                    Which past paper is this for?{" "}
                    <select name="paperId" defaultValue={u.link?.paperId ?? papers[0]?.id}>
                      {papers.map((p) => (
                        <option key={p.id} value={p.id}>
                          {paperName(p)}
                        </option>
                      ))}
                    </select>
                  </label>{" "}
                  <button type="submit" className="btn btn-secondary">
                    {u.link === null ? "Use this paper" : "Change paper"}
                  </button>
                </form>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

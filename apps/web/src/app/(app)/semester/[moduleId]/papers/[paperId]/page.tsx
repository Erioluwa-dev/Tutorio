import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { getAuth, getPastPapers } from "@/lib/server";
import { BackButton } from "../../../../_components/row-icons";
import { AutoRefresh, ConfirmPaperButton, RetryButton, ReviewItemCard } from "../_backend/review";
import { ShareToggle } from "../_backend/share-toggle";

export const dynamic = "force-dynamic";

/** One past paper: while it is read, then "Check the split" (review), then the confirmed questions. Plain backend UI (V-005 restyles it). */
export default async function PaperPage({ params }: { params: Promise<{ moduleId: string; paperId: string }> }) {
  const { moduleId, paperId } = await params;
  const session = await getAuth().api.getSession({ headers: await headers() });
  if (!session) redirect("/sign-in");
  const result = await getPastPapers().getPaper(session.user.id, paperId);
  if (!result.ok || result.value.moduleId !== moduleId) notFound();
  const paper = result.value;
  const title = paper.label ?? paper.fileName;
  const reading = paper.status === "extracting" || paper.status === "awaiting_map";
  const drafts = paper.items.filter((i) => !i.confirmed);
  const untagged = paper.items.filter((i) => i.needsTag).length;

  return (
    <div className="module-page">
      <BackButton href={`/semester/${moduleId}`} label="Back to the course" />
      <h1>{title}</h1>
      <ShareToggle moduleId={moduleId} paperId={paperId} code={paper.sharingScope.code} institution={paper.sharingScope.institution} on={paper.shareRequested} />
      <AutoRefresh active={reading} />
      {paper.status === "awaiting_map" && <p role="status">This paper will be read as soon as the course map is built.</p>}
      {paper.status === "extracting" && <p role="status">We&apos;re reading this paper. This takes a minute or two.</p>}
      {paper.status === "failed" && (
        <>
          <p role="alert" className="error">
            {paper.message}
          </p>
          <RetryButton moduleId={moduleId} paperId={paperId} />
        </>
      )}
      {paper.status === "review" && (
        <>
          <h2>Check the split</h2>
          <p>
            We found {paper.items.length} questions. Fix anything that looks wrong, then confirm. Practice and answer checks start after confirmation.
          </p>
        </>
      )}
      {paper.status === "confirmed" && (
        <p>
          {paper.counts.verified} verified · {paper.counts.proposed} proposed · {paper.counts.unkeyed} with no answer yet · {paper.counts.disputed} disputed
        </p>
      )}
      <a href={`/semester/${moduleId}/${paper.uploadId}/file`}>Open the original file</a>
      <ol className="plain" data-testid="paper-items">
        {paper.items.map((item, i) => (
          <ReviewItemCard
            key={item.questionId}
            moduleId={moduleId}
            paperId={paperId}
            item={{ ...item, conceptIds: item.concepts.map((c) => c.id) }}
            concepts={paper.concepts}
            nextId={!item.confirmed && drafts.some((d) => d.questionId === paper.items[i + 1]?.questionId) ? (paper.items[i + 1]?.questionId ?? null) : null}
          />
        ))}
      </ol>
      {paper.status === "review" && (
        <ConfirmPaperButton moduleId={moduleId} paperId={paperId} disabledReason={untagged > 0 ? `${String(untagged)} question${untagged === 1 ? "" : "s"} still need a topic.` : null} />
      )}
    </div>
  );
}

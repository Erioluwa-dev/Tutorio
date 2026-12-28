import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import "./paper.css";
import { getAuth, getPastPapers } from "@/lib/server";
import { BackButton } from "../../../../_components/row-icons";
import { AutoRefresh, ConfirmPaperButton, PaperQuestions, RetryButton } from "../_backend/review";
import { ShareToggle } from "../_backend/share-toggle";

export const dynamic = "force-dynamic";

/** One past paper: while it is read, then "Check the split" (review), then the confirmed questions. */
export default async function PaperPage({ params }: { params: Promise<{ moduleId: string; paperId: string }> }) {
  const { moduleId, paperId } = await params;
  const session = await getAuth().api.getSession({ headers: await headers() });
  if (!session) redirect("/sign-in");
  const result = await getPastPapers().getPaper(session.user.id, paperId);
  if (!result.ok || result.value.moduleId !== moduleId) notFound();
  const paper = result.value;
  const title = paper.label ?? paper.fileName;
  const reading = paper.status === "extracting" || paper.status === "awaiting_map";
  const untagged = paper.items.filter((i) => i.needsTag).length;
  const items = paper.items.map((item) => ({ ...item, conceptIds: item.concepts.map((concept) => concept.id) }));

  return (
    <div className="module-page paper-page">
      <header className="paper-header">
        <BackButton href={`/semester/${moduleId}`} label="Back to the course" />
        <span>Past papers</span>
        {paper.status === "review" && items.length > 0 && (
          <a className="btn btn-secondary btn-sm" href="#paper-items">Check the split</a>
        )}
      </header>
      <div className="paper-main">
        <div className="paper-title">
          <h1>{title}</h1>
          {paper.status === "confirmed" && <p>{paper.itemCount} questions found. Only verified answers count toward mastery.</p>}
          {paper.status === "review" && (
            <p>We found {paper.items.length} questions. Review the split and correct any issues before confirming.</p>
          )}
        </div>
        <AutoRefresh active={reading} />
        {paper.status === "awaiting_map" && <p role="status">This paper will be read as soon as the course map is built.</p>}
        {paper.status === "extracting" && <p role="status">We&apos;re reading this paper. This takes a minute or two.</p>}
        {paper.status === "failed" && (
          <>
            <p role="alert" className="error">{paper.message}</p>
            <RetryButton moduleId={moduleId} paperId={paperId} />
          </>
        )}
        <a className="btn btn-secondary paper-file" href={`/semester/${moduleId}/${paper.uploadId}/file`}>Open the original file</a>
        {(paper.status === "confirmed" || paper.status === "review") && (
          <PaperQuestions
            moduleId={moduleId}
            paperId={paperId}
            concepts={paper.concepts}
            items={items}
            counts={paper.status === "confirmed" ? paper.counts : null}
          />
        )}
        <ShareToggle
          moduleId={moduleId}
          paperId={paperId}
          code={paper.sharingScope.code}
          institution={paper.sharingScope.institution}
          on={paper.shareRequested}
        />
        {paper.status === "review" && (
          <ConfirmPaperButton
            moduleId={moduleId}
            paperId={paperId}
            disabledReason={untagged > 0 ? `${String(untagged)} question${untagged === 1 ? "" : "s"} still need a topic.` : null}
          />
        )}
      </div>
    </div>
  );
}

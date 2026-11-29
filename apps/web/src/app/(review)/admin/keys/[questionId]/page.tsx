import { notFound } from "next/navigation";
import { getKeyReviewItem, keyReviewScope, listKeyReviewQueue } from "@tutorio/db";
import { requireReviewer } from "@/lib/reviewer";
import { getDb } from "@/lib/server";
import { KeyReviewDetail } from "../_backend/detail";

const PAGE_SIZE = 25;

export default async function KeyReviewPage({ params, searchParams }: {
  params: Promise<{ questionId: string }>;
  searchParams: Promise<{ page?: string | string[] }>;
}) {
  const reviewer = await requireReviewer();
  const [{ questionId }, { page: requested }] = await Promise.all([params, searchParams]);
  const page = typeof requested === "string" && /^[1-9]\d{0,5}$/.test(requested) ? Number(requested) : 1;
  const db = getDb();
  const scope = keyReviewScope(reviewer);
  const [item, queueItems] = await Promise.all([
    getKeyReviewItem(db, questionId, scope),
    listKeyReviewQueue(db, scope, { limit: PAGE_SIZE + 1, offset: (page - 1) * PAGE_SIZE }),
  ]);
  if (item === null) notFound();
  return <KeyReviewDetail
    item={item}
    queueItems={queueItems.slice(0, PAGE_SIZE)}
    page={page}
    hasNext={queueItems.length > PAGE_SIZE}
    admin={reviewer.kind === "admin"}
  />;
}

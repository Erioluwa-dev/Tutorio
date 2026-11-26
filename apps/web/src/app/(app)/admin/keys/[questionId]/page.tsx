import { notFound } from "next/navigation";
import { getKeyReviewItem, keyReviewScope } from "@tutorio/db";
import { requireReviewer } from "@/lib/reviewer";
import { getDb } from "@/lib/server";
import { KeyReviewDetail } from "../_backend/detail";

export default async function KeyReviewPage({ params }: { params: Promise<{ questionId: string }> }) {
  const reviewer = await requireReviewer();
  const { questionId } = await params;
  const item = await getKeyReviewItem(getDb(), questionId, keyReviewScope(reviewer));
  if (item === null) notFound();
  return <KeyReviewDetail item={item} admin={reviewer.kind === "admin"} />;
}

import { keyReviewScope, listKeyReviewQueue } from "@tutorio/db";
import { requireReviewer } from "@/lib/reviewer";
import { getDb } from "@/lib/server";
import { KeyQueue } from "./_backend/queue";

const PAGE_SIZE = 25;

export default async function KeyQueuePage({ searchParams }: { searchParams: Promise<{ page?: string | string[] }> }) {
  const reviewer = await requireReviewer();
  const { page: requested } = await searchParams;
  const page = typeof requested === "string" && /^[1-9]\d{0,5}$/.test(requested) ? Number(requested) : 1;
  const items = await listKeyReviewQueue(getDb(), keyReviewScope(reviewer), { limit: PAGE_SIZE + 1, offset: (page - 1) * PAGE_SIZE });
  return <KeyQueue items={items.slice(0, PAGE_SIZE)} hasNext={items.length > PAGE_SIZE} page={page} admin={reviewer.kind === "admin"} />;
}

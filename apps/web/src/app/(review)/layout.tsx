import type { ReactNode } from "react";
import { AppFrame } from "@/app/(app)/_components/app-frame";
import { requireReviewer } from "@/lib/reviewer";

export const dynamic = "force-dynamic";

// Review URLs use the same chrome once authorized, with a 404 for signed-out visitors.
export default async function ReviewLayout({ children }: { children: ReactNode }) {
  const reviewer = await requireReviewer();
  return <AppFrame showAdmin={reviewer.kind === "admin"}>{children}</AppFrame>;
}

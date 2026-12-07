import { headers } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getAuth } from "@/lib/server";
import { CreditsPanel } from "./credits-panel";
import "./credits.css";

export const dynamic = "force-dynamic";

/** Credits (under Me): the three rolling windows from GET /api/credits. */
export default async function CreditsPage() {
  const session = await getAuth().api.getSession({ headers: await headers() });
  if (!session) redirect("/sign-in");
  return (
    <>
      <Link className="btn btn-quiet btn-sm" href="/settings">
        Back to Me
      </Link>
      <CreditsPanel />
    </>
  );
}

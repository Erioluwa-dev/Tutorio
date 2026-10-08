import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getAuth } from "@/lib/server";
import { SignOutButton } from "./sign-out-button";

export const dynamic = "force-dynamic";

export default async function DashboardPage() {
  // Re-checked here: layouts don't re-render on every navigation, so the page must not rely on them.
  const session = await getAuth().api.getSession({ headers: await headers() });
  if (!session) redirect("/sign-in");
  return (
    <>
      <h1>Welcome, {session.user.name}</h1>
      <p>Your learning dashboard is coming soon.</p>
      <SignOutButton />
    </>
  );
}

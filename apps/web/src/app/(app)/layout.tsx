import { headers } from "next/headers";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { getAuth } from "@/lib/server";
import { AppHeader } from "./_components/app-header";

export const dynamic = "force-dynamic";

// Pages and actions re-check the session themselves; layouts don't re-render on every navigation.
export default async function AppLayout({ children }: { children: ReactNode }) {
  const session = await getAuth().api.getSession({ headers: await headers() });
  if (!session) redirect("/sign-in");
  return (
    <div className="app">
      <AppHeader name={session.user.name} />
      <div className="app-body">{children}</div>
    </div>
  );
}

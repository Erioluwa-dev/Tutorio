import { headers } from "next/headers";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { isAdmin } from "@/lib/admin";
import { getAuth } from "@/lib/server";
import { AppBar } from "./_components/app-bar";
import { TabBar } from "./_components/app-nav";

export const dynamic = "force-dynamic";

// Pages and actions re-check the session themselves; layouts don't re-render on every navigation.
export default async function AppLayout({ children }: { children: ReactNode }) {
  const session = await getAuth().api.getSession({ headers: await headers() });
  if (!session) redirect("/sign-in");
  return (
    <>
      <AppBar showAdmin={isAdmin(session.user.email, process.env)} />
      <main id="main" tabIndex={-1}>
        {children}
      </main>
      <TabBar />
    </>
  );
}

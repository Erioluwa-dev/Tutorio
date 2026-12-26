import type { ReactNode } from "react";
import { AppBar } from "./app-bar";
import { TabBar } from "./app-nav";

export function AppFrame({ children, showAdmin }: { children: ReactNode; showAdmin: boolean }) {
  return (
    <>
      <AppBar showAdmin={showAdmin} />
      <main id="main" tabIndex={-1}>{children}</main>
      <TabBar />
    </>
  );
}

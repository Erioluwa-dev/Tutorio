import Link from "next/link";
import { AdminPhoneLink, AppNav } from "./app-nav";
import { ThemeToggle } from "./theme-toggle";
import { TimezoneCookie } from "./timezone-cookie";

/**
 * Persistent top bar: the logo, the destinations on wide screens (the tab bar has them on phones), Admin for admins,
 * and the theme. The bottom tab bar is rendered separately by the app layout.
 */
export function AppBar({ showAdmin }: { showAdmin: boolean }) {
  return (
    <header className="app-bar no-print">
      <div className="app-bar-inner">
        <Link href="/dashboard" className="app-logo">
          Tutorio
        </Link>
        <AppNav showAdmin={showAdmin} />
        {showAdmin && <AdminPhoneLink />}
        <ThemeToggle />
        <TimezoneCookie />
      </div>
    </header>
  );
}

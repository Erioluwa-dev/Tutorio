import Link from "next/link";
import { ThemeToggle } from "./theme-toggle";
import { TimezoneCookie } from "./timezone-cookie";

/** Persistent app chrome: home, the two places a learner returns to, settings, and the theme. */
export function AppBar({ showAdmin }: { showAdmin: boolean }) {
  return (
    <header className="app-bar no-print">
      <div className="app-bar-inner">
        <Link href="/dashboard" className="app-logo">
          Tutorio
        </Link>
        <nav aria-label="App" className="app-nav">
          <Link href="/dashboard">Today</Link>
          <Link href="/semester">My semester</Link>
          <Link href="/review">Review</Link>
          <Link href="/settings">Settings</Link>
          {showAdmin && <Link href="/admin">Admin</Link>}
        </nav>
        <ThemeToggle />
        <TimezoneCookie />
      </div>
    </header>
  );
}

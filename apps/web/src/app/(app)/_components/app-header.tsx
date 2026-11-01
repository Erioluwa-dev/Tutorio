import Link from "next/link";
import { SignOutButton } from "../dashboard/sign-out-button";

export function AppHeader({ name }: { name: string }) {
  return (
    <header className="app-bar">
      <div className="app-bar-inner">
        <Link href="/dashboard" className="app-brand">
          Tutorio<span aria-hidden="true">.</span>
        </Link>
        <nav aria-label="Main" className="app-nav">
          <Link href="/dashboard">Today</Link>
          <Link href="/courses/new">New course</Link>
        </nav>
        <div className="app-user">
          <span className="muted">{name}</span>
          <SignOutButton />
        </div>
      </div>
    </header>
  );
}

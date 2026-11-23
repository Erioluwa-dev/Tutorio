import Link from "next/link";
import type { ReactNode } from "react";
import "./auth.css";

type Mode = "sign-up" | "sign-in";

/**
 * Shared frame for /sign-up and /sign-in: a back button to the landing page, the title, and a two-way switch between
 * the pages. The switch is two links (each page has its own URL), so it uses aria-current rather than tab roles.
 */
export function AuthFrame({ mode, title, lede, children }: { mode: Mode; title: string; lede: string; children: ReactNode }) {
  return (
    <main id="main" tabIndex={-1} className="auth">
      <header className="auth-head">
        <Link href="/" className="icon-btn" aria-label="Back to the home page">
          <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="m15 6-6 6 6 6" />
          </svg>
        </Link>
        <span className="auth-brand">Tutorio</span>
      </header>
      <div>
        <h1>{title}</h1>
        <p className="auth-lede">{lede}</p>
      </div>
      <nav aria-label="Account" className="auth-switch">
        <Link href="/sign-up" aria-current={mode === "sign-up" ? "page" : undefined}>
          Sign up
        </Link>
        <Link href="/sign-in" aria-current={mode === "sign-in" ? "page" : undefined}>
          Sign in
        </Link>
      </nav>
      {children}
    </main>
  );
}

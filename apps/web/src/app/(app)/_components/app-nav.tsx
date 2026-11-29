"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

/** The four places a student returns to. Settings is called "Me" in navigation (docs/13_FRONTEND_REDESIGN.md). */
export const DESTINATIONS = [
  { href: "/dashboard", label: "Today", icon: ["M3 11 12 4l9 7", "M5 10v10h14V10"] },
  { href: "/semester", label: "Semester", icon: ["M4 5h16v14H4z", "M4 10h16", "M9 5v14"] },
  { href: "/review", label: "Review", icon: ["M3 12a9 9 0 1 0 3-6.7", "M3 4v5h5"] },
  { href: "/settings", label: "Me", icon: ["M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8z", "M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6"] },
] as const;

const ADMIN = { href: "/admin", label: "Admin" } as const;

/** True for the destination itself and anything under it (/semester/abc is still Semester). */
export function isActive(pathname: string | null, href: string): boolean {
  if (pathname === null) return false;
  return pathname === href || pathname.startsWith(`${href}/`);
}

/** A learning session (/learn/<id>) is focused: no tab bar. The summary page after it keeps the tab bar. */
export function isFocusedSession(pathname: string | null): boolean {
  return pathname !== null && /^\/learn\/[^/]+\/?$/.test(pathname);
}

function current(pathname: string | null, href: string): "page" | undefined {
  return isActive(pathname, href) ? "page" : undefined;
}

/** Wide screens: the destinations in the top bar, plus Admin for admins. Hidden below 48rem by CSS. */
export function AppNavView({ pathname, showAdmin }: { pathname: string | null; showAdmin: boolean }) {
  return (
    <nav aria-label="Primary" className="app-nav">
      <ul>
        {DESTINATIONS.map((d) => (
          <li key={d.href}>
            <Link href={d.href} aria-current={current(pathname, d.href)}>
              {d.label}
            </Link>
          </li>
        ))}
        {showAdmin && (
          <li>
            <Link href={ADMIN.href} aria-current={current(pathname, ADMIN.href)}>
              {ADMIN.label}
            </Link>
          </li>
        )}
      </ul>
    </nav>
  );
}

/** Phones: Admin as a small button in the top bar, since the tab bar holds only the four student destinations. */
export function AdminPhoneLinkView({ pathname }: { pathname: string | null }) {
  return (
    <Link href={ADMIN.href} className="btn btn-secondary btn-sm app-admin-phone" aria-current={current(pathname, ADMIN.href)}>
      {ADMIN.label}
    </Link>
  );
}

/** Phones: the bottom tab bar. Renders nothing in a learning session. Hidden at 48rem and up by CSS. */
export function TabBarView({ pathname }: { pathname: string | null }) {
  if (isFocusedSession(pathname)) return null;
  return (
    <nav aria-label="Primary" className="tab-bar no-print">
      <ul>
        {DESTINATIONS.map((d) => (
          <li key={d.href}>
            <Link href={d.href} aria-current={current(pathname, d.href)}>
              <span className="tab-pill" aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  {d.icon.map((path) => (
                    <path key={path} d={path} />
                  ))}
                </svg>
              </span>
              {d.label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

export function AppNav({ showAdmin }: { showAdmin: boolean }) {
  return <AppNavView pathname={usePathname()} showAdmin={showAdmin} />;
}

export function AdminPhoneLink() {
  return <AdminPhoneLinkView pathname={usePathname()} />;
}

export function TabBar() {
  return <TabBarView pathname={usePathname()} />;
}

/**
 * Who may open /admin: the comma-separated ADMIN_EMAILS variable, compared case-insensitively.
 * Sign-up does not verify email yet, so an address must belong to an existing account before it is listed;
 * otherwise anyone could register that address and become an admin.
 */
export function adminEmails(env: Record<string, string | undefined>): ReadonlySet<string> {
  return new Set(
    (env.ADMIN_EMAILS ?? "")
      .split(",")
      .map((e) => e.trim().toLowerCase())
      .filter((e) => e !== ""),
  );
}

export function isAdmin(email: string | null | undefined, env: Record<string, string | undefined>): boolean {
  if (email === null || email === undefined) return false;
  return adminEmails(env).has(email.trim().toLowerCase());
}

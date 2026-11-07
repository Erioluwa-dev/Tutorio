import Link from "next/link";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getAuth } from "@/lib/server";
import { SignOutButton } from "../dashboard/sign-out-button";
import { PasswordForm, ProfileForm } from "./forms";

export const dynamic = "force-dynamic";

export default async function SettingsPage() {
  // Re-checked here: layouts don't re-render on every navigation, so the page must not rely on them.
  const session = await getAuth().api.getSession({ headers: await headers() });
  if (!session) redirect("/sign-in");
  return (
    <>
      <p>
        <Link href="/dashboard">Dashboard</Link>
      </p>
      <h1>Settings</h1>

      <section aria-labelledby="profile-heading">
        <h2 id="profile-heading">Profile</h2>
        <p>
          Email: <strong>{session.user.email}</strong>
        </p>
        <ProfileForm name={session.user.name} />
      </section>

      <section aria-labelledby="password-heading">
        <h2 id="password-heading">Password</h2>
        <PasswordForm />
      </section>

      <section aria-labelledby="signout-heading">
        <h2 id="signout-heading">Sign out</h2>
        <SignOutButton />
      </section>
    </>
  );
}

"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type SubmitEvent } from "react";
import { authClient } from "@/lib/auth-client";
import { AuthFrame } from "../_auth/auth-frame";

function field(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === "string" ? value : "";
}

export default function SignInPage() {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function onSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setPending(true);
    setError(null);
    try {
      const { error: authError } = await authClient.signIn.email({
        email: field(form, "email"),
        password: field(form, "password"),
      });
      if (authError) {
        setError(authError.message ?? "Could not sign in.");
        return;
      }
      router.push("/dashboard");
    } catch {
      setError("Network error. Please try again.");
    } finally {
      setPending(false);
    }
  }

  return (
    <AuthFrame mode="sign-in" title="Welcome back" lede="Sign in to pick up where you left off.">
      <form onSubmit={(e) => void onSubmit(e)} aria-describedby={error ? "form-error" : undefined}>
        <div className="field">
          <label htmlFor="email">Email</label>
          <input id="email" name="email" type="email" autoComplete="email" required />
        </div>
        <div className="field">
          <label htmlFor="password">Password</label>
          <input id="password" name="password" type="password" autoComplete="current-password" required />
        </div>
        {error && (
          <p id="form-error" role="alert" className="error">
            {error}
          </p>
        )}
        <div className="auth-actions">
          <button type="submit" className="btn btn-primary" disabled={pending}>
            {pending ? "Signing in..." : "Sign in"}
          </button>
          <Link href="/sign-up" className="btn btn-secondary">
            Create an account
          </Link>
        </div>
      </form>
    </AuthFrame>
  );
}

"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type SubmitEvent } from "react";
import { AI_SIGNUP_TEXT } from "@tutorio/core";
import { authClient } from "@/lib/auth-client";
import { AuthFrame } from "../_auth/auth-frame";

function field(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === "string" ? value : "";
}

export default function SignUpPage() {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function onSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setPending(true);
    setError(null);
    try {
      const { error: authError } = await authClient.signUp.email({
        name: field(form, "name"),
        email: field(form, "email"),
        password: field(form, "password"),
      });
      if (authError) {
        setError(authError.message ?? "Could not create the account.");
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
    <AuthFrame mode="sign-up" title="Create your account" lede="It takes a minute.">
      <form onSubmit={(e) => void onSubmit(e)} aria-describedby={error ? "form-error" : undefined}>
        <div className="field">
          <label htmlFor="name">Name</label>
          <input id="name" name="name" autoComplete="name" required />
        </div>
        <div className="field">
          <label htmlFor="email">Email</label>
          <input id="email" name="email" type="email" autoComplete="email" required />
        </div>
        <div className="field">
          <label htmlFor="password">Password (at least 8 characters)</label>
          <input id="password" name="password" type="password" autoComplete="new-password" minLength={8} required />
        </div>
        {error && (
          <p id="form-error" role="alert" className="error">
            {error}
          </p>
        )}
        <p className="auth-notice">{AI_SIGNUP_TEXT}</p>
        <div className="auth-actions">
          <button type="submit" className="btn btn-primary" disabled={pending}>
            {pending ? "Creating..." : "Create account"}
          </button>
          <Link href="/sign-in" className="btn btn-secondary">
            I already have an account
          </Link>
        </div>
      </form>
    </AuthFrame>
  );
}

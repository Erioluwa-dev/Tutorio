"use client";

import { useRouter } from "next/navigation";
import { useState, type SubmitEvent } from "react";
import { authClient } from "@/lib/auth-client";

// Matches MIN_PASSWORD_LENGTH in lib/auth.ts and the sign-up form; the server enforces it too.
const MIN_PASSWORD_LENGTH = 8;

function field(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === "string" ? value : "";
}

type Status = { kind: "idle" } | { kind: "busy" } | { kind: "done"; message: string } | { kind: "error"; message: string };

function StatusLine({ status }: { status: Status }) {
  if (status.kind === "done") return <p role="status">{status.message}</p>;
  if (status.kind === "error")
    return (
      <p role="alert" className="error">
        {status.message}
      </p>
    );
  return null;
}

export function ProfileForm({ name }: { name: string }) {
  const router = useRouter();
  const [value, setValue] = useState(name);
  const [status, setStatus] = useState<Status>({ kind: "idle" });

  async function onSubmit(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    const next = value.trim();
    if (next === "") {
      setStatus({ kind: "error", message: "Please enter your name." });
      return;
    }
    setStatus({ kind: "busy" });
    try {
      const { error } = await authClient.updateUser({ name: next });
      if (error) {
        setStatus({ kind: "error", message: error.message ?? "Could not save your name." });
        return;
      }
      setStatus({ kind: "done", message: "Saved." });
      router.refresh();
    } catch {
      setStatus({ kind: "error", message: "Network error. Please try again." });
    }
  }

  return (
    <form onSubmit={(e) => void onSubmit(e)}>
      <div className="field">
        <label htmlFor="name">Name</label>
        <input id="name" name="name" autoComplete="name" maxLength={100} value={value} onChange={(e) => {
              setValue(e.target.value);
            }} required />
      </div>
      <button type="submit" className="btn btn-primary" disabled={status.kind === "busy"}>
        {status.kind === "busy" ? "Saving…" : "Save name"}
      </button>
      <StatusLine status={status} />
    </form>
  );
}

export function PasswordForm() {
  const [status, setStatus] = useState<Status>({ kind: "idle" });

  async function onSubmit(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const data = new FormData(form);
    const currentPassword = field(data, "currentPassword");
    const newPassword = field(data, "newPassword");
    const confirm = field(data, "confirmPassword");
    if (newPassword.length < MIN_PASSWORD_LENGTH) {
      setStatus({ kind: "error", message: `Your new password needs at least ${String(MIN_PASSWORD_LENGTH)} characters.` });
      return;
    }
    if (newPassword !== confirm) {
      setStatus({ kind: "error", message: "The new passwords don't match." });
      return;
    }
    setStatus({ kind: "busy" });
    try {
      // Signing out other devices means a leaked old password stops working everywhere at once.
      const { error } = await authClient.changePassword({ currentPassword, newPassword, revokeOtherSessions: true });
      if (error) {
        setStatus({ kind: "error", message: error.message ?? "Could not change your password." });
        return;
      }
      form.reset();
      setStatus({ kind: "done", message: "Password changed. Other devices have been signed out." });
    } catch {
      setStatus({ kind: "error", message: "Network error. Please try again." });
    }
  }

  return (
    <form onSubmit={(e) => void onSubmit(e)}>
      <div className="field">
        <label htmlFor="currentPassword">Current password</label>
        <input id="currentPassword" name="currentPassword" type="password" autoComplete="current-password" required />
      </div>
      <div className="field">
        <label htmlFor="newPassword">New password</label>
        <input id="newPassword" name="newPassword" type="password" autoComplete="new-password" minLength={MIN_PASSWORD_LENGTH} required />
      </div>
      <div className="field">
        <label htmlFor="confirmPassword">Confirm new password</label>
        <input id="confirmPassword" name="confirmPassword" type="password" autoComplete="new-password" minLength={MIN_PASSWORD_LENGTH} required />
      </div>
      <button type="submit" className="btn btn-primary" disabled={status.kind === "busy"}>
        {status.kind === "busy" ? "Changing…" : "Change password"}
      </button>
      <StatusLine status={status} />
    </form>
  );
}

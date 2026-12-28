"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { authClient } from "@/lib/auth-client";
import { clearOfflineCachesInBrowser } from "@/lib/offline-cache";

export function SignOutButton() {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);

  async function onClick() {
    setError(null);
    try {
      const { error: authError } = await authClient.signOut();
      if (authError) {
        setError(authError.message ?? "Could not sign out.");
        return;
      }
      // P-003: a shared phone keeps none of this student's saved notes.
      await clearOfflineCachesInBrowser();
      router.push("/sign-in");
      router.refresh();
    } catch {
      setError("Network error. Please try again.");
    }
  }

  return (
    <>
      <button type="button" onClick={() => void onClick()}>
        Sign out
      </button>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
    </>
  );
}

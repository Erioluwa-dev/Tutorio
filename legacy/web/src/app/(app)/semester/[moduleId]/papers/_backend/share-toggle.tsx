"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { setPaperSharingAction } from "../actions";

export function ShareToggle({ moduleId, paperId, code, institution, on }: {
  moduleId: string;
  paperId: string;
  code: string;
  institution: string;
  on: boolean;
}) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function toggle() {
    setError(null);
    setPending(true);
    try {
      const result = await setPaperSharingAction(moduleId, paperId, !on);
      if (!result.ok) setError(result.message);
      else router.refresh();
    } catch {
      setError("Couldn't update sharing. Please try again.");
    } finally {
      setPending(false);
    }
  }

  return (
    <div>
      <button className="btn btn-secondary" type="button" role="switch" aria-checked={on} disabled={pending} onClick={() => void toggle()}>
        Share these questions with other students taking {code} at {institution}
      </button>
      <p className="muted">{on ? "Sharing is on." : "Sharing is off."} Only confirmed questions can be shared. Your files and name stay private.</p>
      {error !== null && <p role="alert" className="error">{error}</p>}
    </div>
  );
}

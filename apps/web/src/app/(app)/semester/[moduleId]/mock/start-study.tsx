"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { startStudyFromMockAction } from "./actions";
export function StartStudyButton({ moduleId, conceptId, label }: { moduleId: string; conceptId: string; label: string }) {
  const [error, setError] = useState("");
  const [pending, startTransition] = useTransition();
  const router = useRouter();
  return <><button className="btn btn-primary btn-block" type="button" disabled={pending} onClick={() => { startTransition(async () => { const result = await startStudyFromMockAction(moduleId, conceptId); if (!result.ok) { setError(result.message); return; } router.push(result.href); }); }}>{pending ? "Preparing study…" : label}</button>{error && <p className="mock-error" role="alert">{error}</p>}</>;
}

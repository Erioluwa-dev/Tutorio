"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTransition } from "react";

/** A session that could not be loaded: friendly text, a retry, and a way out. Never raw error text. */
export function SessionFailed({ message }: { message: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <section role="alert" aria-labelledby="failed-heading" className="panel danger">
      <h1 id="failed-heading">We could not load this session</h1>
      <p>{message}</p>
      <p>Your progress is saved, so nothing has been lost.</p>
      <div className="actions">
        <button
          type="button"
          className="btn btn-primary"
          disabled={pending}
          onClick={() => {
            start(() => {
              router.refresh();
            });
          }}
        >
          {pending ? "Trying again..." : "Try again"}
        </button>
        <Link className="btn btn-secondary" href="/dashboard">
          Back to your dashboard
        </Link>
      </div>
    </section>
  );
}

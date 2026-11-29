"use client";

import { useEffect, useState } from "react";

export function MockCountdown({ remainingMs, onExpire }: { remainingMs: number; onExpire: () => void }) {
  const [seconds, setSeconds] = useState(() => Math.ceil(remainingMs / 1000));
  useEffect(() => {
    const end = performance.now() + remainingMs;
    const timer = window.setInterval(() => {
      const remaining = Math.max(0, end - performance.now());
      setSeconds(Math.ceil(remaining / 1000));
      if (remaining === 0) {
        window.clearInterval(timer);
        onExpire();
      }
    }, 250);
    return () => { window.clearInterval(timer); };
  }, [remainingMs, onExpire]);

  return (
    <p className="mock-countdown" role="timer" aria-live="off">
      <span className="sr-only">Time remaining:</span> {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}
    </p>
  );
}

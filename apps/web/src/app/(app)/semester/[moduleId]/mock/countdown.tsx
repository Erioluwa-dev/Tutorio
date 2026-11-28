"use client";

import { useEffect, useState } from "react";

export function MockCountdown({ deadline }: { deadline: string }) {
  const [left, setLeft] = useState(() => Math.max(0, new Date(deadline).getTime() - Date.now()));

  useEffect(() => {
    const update = () => {
      setLeft(Math.max(0, new Date(deadline).getTime() - Date.now()));
    };
    const timer = setInterval(() => {
      update();
    }, 1000);
    return () => {
      clearInterval(timer);
    };
  }, [deadline]);

  useEffect(() => {
    if (left === 0) {
      window.location.reload();
    }
  }, [left]);

  const seconds = Math.ceil(left / 1000);
  return (
    <p role="timer" aria-live="off">
      <strong>Time remaining:</strong> {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}
    </p>
  );
}

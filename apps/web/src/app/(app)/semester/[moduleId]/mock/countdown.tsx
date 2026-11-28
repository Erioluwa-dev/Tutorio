"use client";

import { useEffect, useRef, useState } from "react";

export function MockCountdown({ deadline, onExpire }: { deadline: string; onExpire?: () => void }) {
  const [left, setLeft] = useState(() => Math.max(0, new Date(deadline).getTime() - Date.now()));
  const onExpireRef = useRef(onExpire);
  const handled = useRef(false);
  useEffect(() => { onExpireRef.current = onExpire; }, [onExpire]);
  useEffect(() => {
    const update = () => setLeft(Math.max(0, new Date(deadline).getTime() - Date.now()));
    const timer = setInterval(update, 1000);
    return () => clearInterval(timer);
  }, [deadline]);
  useEffect(() => {
    if (left === 0 && !handled.current) {
      handled.current = true;
      onExpireRef.current?.();
      window.location.reload();
    }
  }, [left]);
  const seconds = Math.ceil(left / 1000);
  return <p className="mock-countdown" role="timer" aria-live="off"><strong>Time remaining:</strong> {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}</p>;
}

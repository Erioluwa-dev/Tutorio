"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { dismissReminder, isReminderDismissed, localDay, type Reminder } from "@/lib/reminders";
import { Icon } from "../_components/row-icons";

function browserStorage(): Storage | undefined {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

/** What is due now, each a full-row link with its own dismiss button. */
export function ReminderList({ reminders, onDismiss }: { reminders: readonly Reminder[]; onDismiss: (id: string) => void }) {
  if (reminders.length === 0) return null;
  return (
    <section aria-labelledby="reminders-heading" className="today-section" data-testid="today-reminders">
      <h2 id="reminders-heading">Due now</h2>
      <ul className="today-rows">
        {reminders.map((reminder) => (
          <li key={reminder.id} className="reminder-row">
            <Link href={reminder.href} className="row-link">
              <span className="row-link-icon">
                <Icon name={reminder.id.startsWith("exam:") ? "calendar" : reminder.id === "reviews" ? "review" : "play"} />
              </span>
              <span className="row-link-body">
                <span className="row-link-title">{reminder.title}</span>
                <span className="row-link-meta">{reminder.detail}</span>
              </span>
              <span className="row-link-action">{reminder.action}</span>
            </Link>
            {/* An icon button keeps the row's text readable at phone width; the label carries the meaning. */}
            <button type="button" className="btn btn-quiet btn-sm reminder-dismiss" aria-label={`Dismiss for today: ${reminder.title}`} onClick={() => { onDismiss(reminder.id); }}>
              <Icon name="close" />
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Reminders computed on the server; dismissals are kept on this device for the rest of the day. */
export function TodayReminders({ reminders }: { reminders: readonly Reminder[] }) {
  // Shown after mount so a reminder dismissed earlier today never flashes back.
  const [visible, setVisible] = useState<readonly Reminder[]>([]);
  useEffect(() => {
    const day = localDay(new Date());
    const storage = browserStorage();
    setVisible(reminders.filter((reminder) => !isReminderDismissed(storage, reminder.id, day)));
  }, [reminders]);
  return (
    <ReminderList
      reminders={visible}
      onDismiss={(id) => {
        dismissReminder(browserStorage(), id, localDay(new Date()));
        setVisible((current) => current.filter((reminder) => reminder.id !== id));
      }}
    />
  );
}

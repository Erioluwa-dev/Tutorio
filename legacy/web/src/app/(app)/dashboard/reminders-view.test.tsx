import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ReminderList } from "./reminders-view";

const reminders = [
  { id: "reviews", title: "2 reviews due", detail: "Base case, Call stack", href: "/review", action: "Review" },
  { id: "exam:m", title: "MTH101 exam in 3 days", detail: "Practise the topics past papers test most.", href: "/semester/m", action: "Open" },
];

describe("ReminderList", () => {
  test("shows each reminder as a full-row link with a labelled dismiss button", () => {
    const html = renderToStaticMarkup(<ReminderList reminders={reminders} onDismiss={() => undefined} />);
    expect(html).toContain("Due now");
    expect(html).toContain('href="/review"');
    expect(html).toContain("MTH101 exam in 3 days");
    expect(html).toContain('aria-label="Dismiss for today: 2 reviews due"');
    expect(html).toContain('type="button"');
  });

  test("renders nothing when nothing is due", () => {
    expect(renderToStaticMarkup(<ReminderList reminders={[]} onDismiss={() => undefined} />)).toBe("");
  });
});

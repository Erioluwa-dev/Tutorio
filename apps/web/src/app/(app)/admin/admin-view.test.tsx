import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { AdminOverview, FlaggedQuestion, OpenContentReport, ReportedQuestion, ReviewItem } from "@tutorio/db";
import { AdminView } from "./admin-view";
import { adminAccess, flagId, select, type QueueData } from "./queue";

const at = new Date("2026-11-20T10:00:00Z");
const reported: ReportedQuestion[] = [
  { questionId: "q1", prompt: "What is the base case?", expectedAnswer: "n == 0", reports: 3, reasons: { wrong_answer: 2, unclear: 1 }, notes: ["Key is off by one"], firstReportedAt: at },
  { questionId: "q2", prompt: "Trace f(3)", expectedAnswer: null, reports: 1, reasons: { unclear: 1 }, notes: [], firstReportedAt: at },
];
const contentReports: OpenContentReport[] = [
  { id: "cr1", kind: "teaching", reason: "incorrect", conceptName: "Base cases", excerpt: "the first sentence", note: "Seems wrong", noteSummary: null, sessionId: "s1", createdAt: at },
];
const flagged: FlaggedQuestion[] = [{ questionId: "q3", reason: "strong_students_fail", prompt: "Which call recurses?", expectedAnswer: "b", detail: "4 of 5 strong students failed", flaggedAt: at }];
const reviews: ReviewItem[] = [
  { id: "r1", createdAt: at, factCard: { id: "f1", syllabusCode: "REC-1", subject: "Recursion", text: "A base case stops recursion." }, question: { id: "q4", prompt: "What stops recursion?", expectedAnswer: "A base case" } },
];
const data: QueueData = {
  counts: { reports: 2, content: 1, flags: 1, checks: 1, retired: 2 },
  reported,
  contentReports,
  flagged,
  reviews,
  retiredIds: ["q8", "q9"],
};
const overview: AdminOverview = {
  users: 5,
  courses: 3,
  sessions: 9,
  activeSessions: 1,
  pendingReviews: 1,
  reportedQuestions: 2,
  flaggedQuestions: 1,
  contentReports: 1,
  agentRuns: { calls: 10, failed: 1, tokens: 1234, cost: 0.5 },
};
const render = (params: { section?: string; item?: string }): string =>
  renderToStaticMarkup(<AdminView overview={overview} data={data} selection={select(params, data)} />);

describe("admin access", () => {
  test("non-admins keep the existing not-found denial and signed-out visitors go to sign-in", () => {
    const env = { ADMIN_EMAILS: "ops@example.test" };
    expect(adminAccess(null, env)).toBe("sign-in");
    expect(adminAccess({ user: { email: "student@example.test" } }, env)).toBe("not-found");
    expect(adminAccess({ user: { email: "OPS@example.test" } }, env)).toBe("ok");
    expect(adminAccess({ user: { email: "ops@example.test" } }, {})).toBe("not-found");
  });
});

describe("section nav", () => {
  test("lists every section with its real count and marks the current one", () => {
    const html = render({});
    const nav = /<nav aria-label="Review queue sections"[\s\S]*?<\/nav>/.exec(html)?.[0] ?? "";
    const entries = [...nav.matchAll(/<a([^>]*)><span>([^<]+)<\/span><span class="admin-count">(\d+)/g)].map((m) => [m[2], m[3], (m[1] ?? "").includes('aria-current="true"')]);
    expect(entries).toEqual([
      ["Question reports", "2", true],
      ["Content reports", "1", false],
      ["Flagged questions", "1", false],
      ["Fact checks", "1", false],
      ["Retired questions", "2", false],
    ]);
    expect(nav).toContain('href="/admin?section=content"');
  });
});

describe("selection by search param", () => {
  test("defaults to question reports with the first item selected", () => {
    const s = select({}, data);
    expect(s.section).toBe("reports");
    expect(s.selected?.id).toBe("q1");
    expect(s.missing).toBe(false);
  });

  test("selects the item named in the URL and shows its context and decision buttons", () => {
    const html = render({ section: "reports", item: "q2" });
    expect(html).toContain('<h2 id="admin-detail-heading">Reported question</h2>');
    expect(html).toMatch(/<div class="admin-prompt"><div><p class="prose">Trace f\(3\)<\/p>/);
    expect(html).toMatch(/aria-current="true" href="\/admin\?section=reports&amp;item=q2#admin-detail"/);
    expect(html).not.toMatch(/aria-current="true" href="[^"]*item=q1#admin-detail"/);
    for (const label of ["Mark as handled", "Nothing wrong", "Retire question"]) expect(html).toContain(`>${label}</button>`);
  });

  test("previews a prompt in the list without code fences and shows it in full in the detail", () => {
    const fenced: QueueData = { ...data, reported: [{ ...(reported[0] as ReportedQuestion), prompt: "Run this:\n```python\nprint(1)\n```" }] };
    const html = renderToStaticMarkup(<AdminView overview={overview} data={fenced} selection={select({}, fenced)} />);
    expect(html).toContain('<span class="row-link-title admin-item-title">Run this: print(1)</span>');
    expect(html).toContain("<pre tabindex=\"0\"><code>print(1)");
  });

  test("keeps list order as the repo returned it", () => {
    const html = render({});
    expect(html.indexOf("item=q1#")).toBeLessThan(html.indexOf("item=q2#"));
  });

  test("shows the reported excerpt and note for content reports, with only their two decisions", () => {
    const html = render({ section: "content", item: "cr1" });
    expect(html).toContain("the first sentence");
    expect(html).toContain("Seems wrong");
    expect(html).toContain(">Mark as handled</button>");
    expect(html).not.toContain("Retire question");
    expect(html).not.toContain('data-slot="answer-evidence"');
  });

  test("shows flag details and the key for flagged questions", () => {
    const html = render({ section: "flags", item: flagId(flagged[0] as FlaggedQuestion) });
    expect(html).toContain("4 of 5 strong students failed");
    expect(html).toContain("Which call recurses?");
  });

  test("shows the fact card with Accept and Reject for fact checks", () => {
    const html = render({ section: "checks" });
    expect(html).toContain("A base case stops recursion.");
    expect(html).toContain(">Accept</button>");
    expect(html).toContain(">Reject</button>");
  });

  test("retired questions have no decision buttons", () => {
    const html = render({ section: "retired", item: "q9" });
    expect(html).toContain("Question q9");
    expect(html).not.toContain("Mark as handled");
  });

  test("falls back to the first item and says so when the selected item was decided", () => {
    const s = select({ section: "reports", item: "gone" }, data);
    expect(s.selected?.id).toBe("q1");
    expect(s.missing).toBe(true);
    expect(render({ section: "reports", item: "gone" })).toContain("That item is no longer open");
  });

  test("an unknown section falls back to question reports", () => {
    expect(select({ section: "nope" }, data).section).toBe("reports");
  });
});

describe("evidence", () => {
  test("links to the answer key review queue from the evidence section", () => {
    const html = render({});
    expect(html).toContain('data-slot="answer-evidence"');
    expect(html).toContain('href="/admin/keys/q1"');
    expect(html).toContain("Open answer evidence");
    expect(html).not.toMatch(/Solve 1|provider A|Supports/);
  });
});

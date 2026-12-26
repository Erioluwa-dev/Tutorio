import type { OpenContentReport, FlaggedQuestion, ReportedQuestion, ReviewItem } from "@tutorio/db";
import { isAdmin } from "@/lib/admin";

/**
 * Who gets what at /admin, unchanged from before the redesign: no session goes to sign-in, anyone not on
 * ADMIN_EMAILS gets a plain not-found (so the page does not advertise itself), admins get the queue.
 */
export function adminAccess(session: { user: { email: string } } | null, env: Record<string, string | undefined>): "sign-in" | "not-found" | "ok" {
  if (session === null) return "sign-in";
  return isAdmin(session.user.email, env) ? "ok" : "not-found";
}

/** The queue's sections, in nav order. */
export const SECTIONS = [
  { id: "reports", label: "Question reports" },
  { id: "content", label: "Content reports" },
  { id: "flags", label: "Flagged questions" },
  { id: "checks", label: "Fact checks" },
  { id: "retired", label: "Retired questions" },
] as const;

export type SectionId = (typeof SECTIONS)[number]["id"];

export type QueueItem =
  | { kind: "reports"; id: string; data: ReportedQuestion }
  | { kind: "content"; id: string; data: OpenContentReport }
  | { kind: "flags"; id: string; data: FlaggedQuestion }
  | { kind: "checks"; id: string; data: ReviewItem }
  | { kind: "retired"; id: string; data: { questionId: string } };

export interface QueueData {
  /** Real totals from adminOverview (and the retired list), so a count is right even past the 50-item list limit. */
  counts: Record<SectionId, number>;
  reported: ReportedQuestion[];
  contentReports: OpenContentReport[];
  flagged: FlaggedQuestion[];
  reviews: ReviewItem[];
  retiredIds: string[];
}

/** A flag is one question and one rule, so both make its id. */
export const flagId = (f: Pick<FlaggedQuestion, "questionId" | "reason">): string => `${f.questionId}:${f.reason}`;

/** The section's items in the order the repo returned them. */
export function itemsFor(section: SectionId, data: QueueData): QueueItem[] {
  switch (section) {
    case "reports":
      return data.reported.map((r) => ({ kind: "reports", id: r.questionId, data: r }));
    case "content":
      return data.contentReports.map((r) => ({ kind: "content", id: r.id, data: r }));
    case "flags":
      return data.flagged.map((f) => ({ kind: "flags", id: flagId(f), data: f }));
    case "checks":
      return data.reviews.map((r) => ({ kind: "checks", id: r.id, data: r }));
    case "retired":
      return data.retiredIds.map((id) => ({ kind: "retired", id, data: { questionId: id } }));
  }
}

const one = (v: string | string[] | undefined): string | undefined => (Array.isArray(v) ? v[0] : v);

export function parseSection(raw: string | string[] | undefined): SectionId {
  const v = one(raw);
  return SECTIONS.find((s) => s.id === v)?.id ?? "reports";
}

export interface Selection {
  section: SectionId;
  items: QueueItem[];
  selected: QueueItem | null;
  /** An item was asked for by URL but is no longer open (usually because it was just decided). */
  missing: boolean;
}

/** Picks the section and item from the URL (?section=…&item=…). Without an item, the first one in the list is shown. */
export function select(params: { section?: string | string[]; item?: string | string[] }, data: QueueData): Selection {
  const section = parseSection(params.section);
  const items = itemsFor(section, data);
  const wanted = one(params.item);
  const match = wanted === undefined ? undefined : items.find((i) => i.id === wanted);
  return { section, items, selected: match ?? items[0] ?? null, missing: wanted !== undefined && match === undefined };
}

export function hrefFor(section: SectionId, item?: string): string {
  const q = new URLSearchParams({ section });
  if (item !== undefined) q.set("item", item);
  return `/admin?${q.toString()}`;
}

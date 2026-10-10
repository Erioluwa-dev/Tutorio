import { createHash } from "node:crypto";
import { asc, eq } from "drizzle-orm";
import type { Db } from "../client";
import { question, questionTemplate } from "../schema";
import { newId } from "./ids";

export const TEMPLATE_STATUSES = ["pending", "confirmed", "reviewed", "retired"] as const;
export type TemplateStatus = (typeof TEMPLATE_STATUSES)[number];

/** Usable for generation and selection: machine-confirmed or human-reviewed, never pending or retired. */
export function isUsableTemplateStatus(status: string): boolean {
  return status === "confirmed" || status === "reviewed";
}

/** Deterministic serialization so the same template always hashes to the same code. */
export function canonicalTemplateBody(body: unknown): string {
  const seen = new Set<unknown>();
  const sort = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(sort);
    if (v !== null && typeof v === "object") {
      if (seen.has(v)) throw new Error("template body must not contain cycles");
      seen.add(v);
      const out: Record<string, unknown> = {};
      for (const k of Object.keys(v).sort()) out[k] = sort((v as Record<string, unknown>)[k]);
      seen.delete(v);
      return out;
    }
    return v;
  };
  return JSON.stringify(sort(body));
}

export function templateCodeHash(canonical: string): string {
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}

export interface TemplateRow {
  id: string;
  codeHash: string;
  status: string;
  created: boolean;
}

/**
 * Stores an approved template body unless its hash is already stored; the first row wins either way,
 * so concurrent approvals of the same template share one row. New rows are `confirmed` (machine checks
 * plus independent solve); only a human review moves a row to `reviewed`. An existing row keeps its
 * status — this never upgrades or downgrades one.
 */
export async function upsertTemplate(db: Db, body: Record<string, unknown>, status: TemplateStatus = "confirmed"): Promise<TemplateRow> {
  const codeHash = templateCodeHash(canonicalTemplateBody(body));
  const inserted = await db
    .insert(questionTemplate)
    .values({ id: newId(), codeHash, body, status })
    .onConflictDoNothing({ target: questionTemplate.codeHash })
    .returning({ id: questionTemplate.id });
  if (inserted.length > 0 && inserted[0] !== undefined) return { id: inserted[0].id, codeHash, status, created: true };
  const [row] = await db.select().from(questionTemplate).where(eq(questionTemplate.codeHash, codeHash));
  if (row === undefined) throw new Error("template upsert returned no row");
  return { id: row.id, codeHash: row.codeHash, status: row.status, created: false };
}

/** Question ids produced by one template, oldest first; used to audit a retired template. */
export async function listQuestionIdsByTemplate(db: Db, templateId: string): Promise<string[]> {
  const rows = await db
    .select({ id: question.id })
    .from(question)
    .where(eq(question.templateId, templateId))
    .orderBy(asc(question.position), asc(question.id));
  return rows.map((r) => r.id);
}

/** Ids of templates that must no longer feed generation or selection. */
export async function listRetiredTemplateIds(db: Db): Promise<string[]> {
  const rows = await db.select({ id: questionTemplate.id }).from(questionTemplate).where(eq(questionTemplate.status, "retired"));
  return rows.map((r) => r.id);
}

/**
 * Retires a template: future instantiation skips it and selection filters out its questions.
 * History is untouched — attempts keep counting what they counted. Returns false when unknown.
 */
export async function retireTemplate(db: Db, templateId: string): Promise<boolean> {
  const rows = await db.update(questionTemplate).set({ status: "retired" }).where(eq(questionTemplate.id, templateId)).returning({ id: questionTemplate.id });
  return rows.length > 0;
}

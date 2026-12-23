import { createHash } from "node:crypto";
import { AI_NOTICE_TEXT, type Citation, type ModuleSheetContent } from "@tutorio/core";
import {
  answeredModuleQuestions,
  getModule,
  getModuleCurriculum,
  getModuleSheet,
  getThinkingLevel,
  isEnrolledInModule,
  listModuleConcepts,
  listVisibleExtraQuestions,
  loadCurriculum,
  pruneModuleSheetCitations,
  upsertModuleSheet,
  type ModuleRow,
  type ModuleSheetRow,
} from "@tutorio/db";
import { DONT_KNOW_RESPONSE } from "../content";
import { fail, ok, runAgent } from "../env";
import { moduleEnv, type ModuleEnvOptions } from "../modules/env";
import type { Result } from "../types";
import { stripNoteMarkers } from "./citations";
import { groundingFor, liveCitations } from "./grounding";
import { leakTargets, leakingTargets, type LeakTarget } from "./leak";
import { citationLines } from "./markdown";
import { sheetPrompt, SheetSchema } from "./prompts";
import { reserveNotesCall, SHEET_ROLE } from "./quota";

const SHEET_EXCERPTS = 10;
const MAX_CONCEPTS = 30;

export interface ModuleSheetView {
  id: string;
  outlineTopic: number | null;
  content: ModuleSheetContent;
  outOfDate: boolean;
  updatedAt: string;
}

function applySheetCitations(content: ModuleSheetContent, refs: readonly Citation[]): ModuleSheetContent {
  const allowed = new Set(refs.map((ref) => ref.n));
  const used = new Set<number>();
  const sections = content.sections.map((section) => ({
    ...section,
    points: section.points.map((point) => {
      const cite = [...new Set(point.cite)].filter((n) => allowed.has(n));
      for (const n of cite) used.add(n);
      return { ...point, cite };
    }),
  }));
  return { ...content, sections, citations: refs.filter((ref) => used.has(ref.n)) };
}

/** Uses the same answer and prompt checks as study notes, against every unanswered module question. */
export function scrubSheet(content: ModuleSheetContent, fallbackTitle: string, targets: readonly LeakTarget[]): ModuleSheetContent {
  const clean = (text: string): string => stripNoteMarkers(text).trim();
  const safe = (text: string, strictness: "standard" | "strict" = "standard"): boolean =>
    text !== "" && leakingTargets(text, targets, strictness, { explicitShortKeys: true }).length === 0;
  const title = clean(content.title);
  const sections = content.sections.flatMap((section) => {
    const heading = clean(section.heading);
    if (!safe(heading)) return [];
    const points = section.points.map((point) => ({ ...point, text: clean(point.text) })).filter((point) => safe(point.text));
    return points.length === 0 ? [] : [{ heading, points }];
  });
  return {
    ...content,
    title: safe(title) ? title : fallbackTitle,
    sections,
    selfCheck: content.selfCheck.map(clean).filter((text) => safe(text, "strict")),
  };
}

export function sheetMarkdown(content: ModuleSheetContent): string {
  const lines = ["# " + content.title, ""];
  for (const section of content.sections) {
    lines.push("## " + section.heading, "");
    for (const point of section.points) {
      const refs = point.cite.map((n) => " [" + String(n) + "]").join("");
      lines.push("- " + point.text + refs);
    }
    lines.push("");
  }
  if (content.selfCheck.length > 0) {
    lines.push("## Self-check", "", ...content.selfCheck.map((text) => "- " + text), "");
  }
  lines.push(...citationLines(content.citations), "---", "", "_" + AI_NOTICE_TEXT + "_");
  return lines.join("\n");
}

export function createModuleSheetService(opts: ModuleEnvOptions) {
  const env = moduleEnv(opts);
  const { db } = env;

  async function enrolledModule(userId: string, moduleId: string, outlineTopic: number | null): Promise<Result<ModuleRow>> {
    const mod = await getModule(db, moduleId);
    if (mod === null || !(await isEnrolledInModule(db, userId, moduleId))) return fail("not_found", "module not found");
    if (outlineTopic !== null && (!Number.isSafeInteger(outlineTopic) || outlineTopic < 1 || outlineTopic > mod.topics.length)) {
      return fail("not_found", "outline topic not found");
    }
    return ok(mod);
  }

  async function prepare(userId: string, mod: ModuleRow, outlineTopic: number | null) {
    const topic = outlineTopic === null ? null : mod.topics[outlineTopic - 1] ?? null;
    const link = await getModuleCurriculum(db, mod.id);
    const curriculum = link === null ? null : await loadCurriculum(db, link.slug);
    const conceptTopics = link === null ? [] : await listModuleConcepts(db, mod.id);
    const matching = new Set(conceptTopics
      .filter((row) => outlineTopic === null || row.outlineTopic === outlineTopic)
      .map((row) => row.conceptId));
    const concepts = (curriculum?.concepts ?? [])
      .filter((c) => matching.has(c.id))
      .slice(0, MAX_CONCEPTS)
      .map(({ name, description }) => ({ name, description }));
    const outline = topic === null ? mod.topics.slice(0, MAX_CONCEPTS) : [topic];
    const inputs = concepts.length === 0 ? outline.map((name) => ({ name, description: "" })) : concepts;
    const grounding = await groundingFor(env, userId, [...matching], {
      owner: { moduleId: mod.id },
      terms: [topic ?? mod.title, ...inputs.map((concept) => concept.name)],
      limit: SHEET_EXCERPTS,
      wholeModule: outlineTopic === null,
    });
    const hash = createHash("sha256")
      .update(JSON.stringify([mod.id, mod.title, outlineTopic, outline, curriculum?.version ?? null, inputs, grounding.fingerprint]))
      .digest("hex");
    return { curriculum, inputs, topic, grounding, hash };
  }

  async function view(row: ModuleSheetRow, hash: string): Promise<ModuleSheetView> {
    const refs = await liveCitations(env, row.userId, row.content.citations);
    const content = refs === row.content.citations ? row.content : applySheetCitations(row.content, refs);
    if (content !== row.content) await pruneModuleSheetCitations(db, row, content);
    return {
      id: row.id,
      outlineTopic: row.outlineTopic,
      content,
      outOfDate: row.groundedHash !== hash || content !== row.content,
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  async function getSheet(userId: string, moduleId: string, outlineTopic: number | null): Promise<Result<ModuleSheetView | null>> {
    const mod = await enrolledModule(userId, moduleId, outlineTopic);
    if (!mod.ok) return mod;
    const stored = await getModuleSheet(db, { userId, moduleId, outlineTopic });
    if (stored === null) return ok(null);
    const { hash } = await prepare(userId, mod.value, outlineTopic);
    return ok(await view(stored, hash));
  }

  async function buildSheet(userId: string, moduleId: string, outlineTopic: number | null, force = false): Promise<Result<ModuleSheetView>> {
    const mod = await enrolledModule(userId, moduleId, outlineTopic);
    if (!mod.ok) return mod;
    const key = { userId, moduleId, outlineTopic };
    const stored = await getModuleSheet(db, key);
    const cached = async (row: ModuleSheetRow): Promise<Result<ModuleSheetView>> => {
      const { hash } = await prepare(userId, mod.value, outlineTopic);
      return ok(await view(row, hash));
    };
    if (stored !== null && !force && !stored.content.fallback) return cached(stored);

    const now = env.now();
    const reservation = await reserveNotesCall(env, userId, now);
    if (reservation === null) {
      if (stored !== null && !force) return cached(stored);
      return fail("notes_limit", "daily notes limit reached; try again tomorrow");
    }
    const { traceId, buildOrder } = reservation;
    const { curriculum, inputs, topic, grounding, hash } = await prepare(userId, mod.value, outlineTopic);

    const [answered, extra] = curriculum === null
      ? [new Set<string>(), []]
      : await Promise.all([
          answeredModuleQuestions(db, userId, curriculum.id, DONT_KNOW_RESPONSE),
          listVisibleExtraQuestions(db, userId, curriculum.id),
        ]);
    const targets = leakTargets([...(curriculum?.questions ?? []), ...extra].filter((q) => !answered.has(q.id)), { includeRubrics: true });
    const out = await runAgent({ ...env, newId: () => traceId }, { userId, sessionId: null, budgetExceeded: false, thinkingLevel: await getThinkingLevel(db, userId) }, {
      tier: "standard",
      role: SHEET_ROLE,
      ...sheetPrompt(mod.value.title, topic, inputs, grounding.hits),
      schema: SheetSchema,
      inputReference: "module:" + moduleId,
    });
    const title = topic === null ? mod.value.title + " summary sheet" : topic + " revision sheet";
    const fallback = (): ModuleSheetContent => scrubSheet({
      title,
      sections: [{
        heading: "Course outline",
        points: inputs.map(({ name, description }) => ({ text: description === "" ? name : name + " - " + description, cite: [] })),
      }],
      selfCheck: [],
      citations: [],
      fallback: true,
    }, title, targets);
    let content = out === null ? fallback() : scrubSheet({
      title: out.result.title,
      sections: out.result.sections,
      selfCheck: out.result.self_check,
      citations: [],
      fallback: false,
    }, title, targets);
    if (!content.fallback && content.sections.length === 0) content = fallback();
    content = applySheetCitations(content, grounding.refs);

    const row = await upsertModuleSheet(db, key, { content, groundedHash: hash, traceId, buildOrder }, now);
    if (content.fallback && !row.content.fallback && row.buildOrder <= buildOrder) {
      return fail("generation_failed", "study sheet rebuild failed");
    }
    return row.buildOrder === buildOrder ? ok(await view(row, hash)) : cached(row);
  }

  async function exportSheet(userId: string, moduleId: string, outlineTopic: number | null): Promise<Result<{ title: string; markdown: string }>> {
    const result = await getSheet(userId, moduleId, outlineTopic);
    if (!result.ok) return result;
    if (result.value === null) return fail("not_found", "no sheet for this topic yet");
    const { content } = result.value;
    return ok({ title: content.title, markdown: sheetMarkdown(content) });
  }

  return { getSheet, buildSheet, exportSheet };
}

export type ModuleSheetService = ReturnType<typeof createModuleSheetService>;

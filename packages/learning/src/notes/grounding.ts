import { createHash } from "node:crypto";
import type { Citation } from "@tutorio/core";
import { listGroundingChunks, listReadyCitationUploadIds, moduleOfCourse, type GroundingOwner } from "@tutorio/db";
import type { Env } from "../env";
import type { NoteHit } from "../materials/prompts";

const EXCERPT_CHARS = 800;
const NOTE_EXCERPTS = 6;

interface GroundingRequest {
  owner: GroundingOwner;
  terms: readonly string[];
  limit: number;
  wholeModule?: boolean;
}

export interface Grounding {
  hits: NoteHit[];
  refs: Citation[];
  fingerprint: string | null;
}

export async function groundingFor(
  env: Pick<Env, "db">,
  userId: string,
  conceptIds: readonly string[],
  query: GroundingRequest,
): Promise<Grounding> {
  const terms = [...new Set(query.terms.map((s) => s.trim().slice(0, 200)).filter(Boolean))];
  const rows = await listGroundingChunks(env.db, { ...query, userId, conceptIds, terms });
  const hits = rows.map(({ fileName, text }) => ({ fileName, text: text.slice(0, EXCERPT_CHARS) }));
  const refs = rows.map((row, i): Citation => ({
    n: i + 1,
    uploadId: row.uploadId,
    fileName: row.fileName,
    pageFrom: row.pageFrom,
    pageTo: row.pageTo,
    passage: row.position + 1,
    // Omitted for page text so existing notes' citations and fingerprints are unchanged.
    ...(row.origin === "text" ? {} : { origin: row.origin }),
  }));
  const fingerprint = rows.length === 0 ? null : createHash("sha256")
    .update(JSON.stringify([rows.map((row) => row.chunkId), hits, refs]))
    .digest("hex");
  return { hits, refs, fingerprint };
}

export async function conceptGrounding(
  env: Pick<Env, "db">,
  userId: string,
  courseId: string,
  concept: { id: string; name: string },
): Promise<Grounding> {
  const mod = await moduleOfCourse(env.db, userId, courseId);
  const owner = mod === null ? { courseId } : { courseId, moduleId: mod.id };
  return groundingFor(env, userId, [concept.id], { owner, terms: [concept.name], limit: NOTE_EXCERPTS });
}

/** Returns the original array when nothing needs pruning. */
export async function liveCitations(env: Pick<Env, "db">, userId: string, citations: Citation[]): Promise<Citation[]> {
  if (citations.length === 0) return citations;
  const live = await listReadyCitationUploadIds(env.db, userId, citations.map((c) => c.uploadId));
  const kept = citations.filter((c) => live.has(c.uploadId));
  return kept.length === citations.length ? citations : kept;
}

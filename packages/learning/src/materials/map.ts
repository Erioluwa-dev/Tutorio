import type { z } from "zod";
import { MAPPING } from "./limits";
import type { MappingSchema } from "./prompts";

/**
 * Keeps only what the model was allowed to say: passage labels that were in the request and concept ids that are
 * in the course's list. Anything else (invented ids, other courses' ids, duplicates, extras beyond the cap) is dropped,
 * so a model, or text that talked it into something, cannot attach a passage to a concept that is not in the list.
 */
export function validMappings(
  output: z.output<typeof MappingSchema>,
  labels: ReadonlyMap<string, string>,
  conceptIds: ReadonlySet<string>,
): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const entry of output.mappings) {
    const chunkId = labels.get(entry.chunk);
    if (chunkId === undefined) continue;
    const kept = out.get(chunkId) ?? [];
    for (const id of entry.concepts) {
      if (kept.length >= MAPPING.maxConceptsPerChunk) break;
      if (conceptIds.has(id) && !kept.includes(id)) kept.push(id);
    }
    if (kept.length > 0) out.set(chunkId, kept);
  }
  return out;
}

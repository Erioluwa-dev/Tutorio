import type { PlannedConcept } from "@tutorio/core";
import type { ModulePlannerOutput } from "./agents";

export const MIN_MODULE_CONCEPTS = 6;
export const MAX_MODULE_CONCEPTS = 30;

export type ModulePlan =
  | { ok: true; concepts: PlannedConcept[]; /** Outline topic (1-based) per concept key; null when the planner added the concept. */ outlineTopics: Map<string, number | null> }
  | { ok: false; code: "refused" | "too_few_concepts" | "too_many_concepts" };

export const kebab = (s: string): string =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");

/**
 * Code, not the model, decides what the map is (D-5): keys are made safe and unique, unknown prerequisites are
 * dropped, an edge that would close a cycle is dropped, concepts follow outline order, and the count must be 6 to 30.
 */
export function validateModulePlan(output: ModulePlannerOutput["result"], topicCount: number): ModulePlan {
  if (output.refusal.trim() !== "") return { ok: false, code: "refused" };

  const seen = new Set<string>();
  const renamed = new Map<string, string>();
  const kept: { planned: PlannedConcept; topic: number | null; wanted: string[] }[] = [];
  for (const c of output.concepts) {
    const key = kebab(c.key) || kebab(c.name);
    if (key === "" || seen.has(key) || c.name.trim() === "" || c.description.trim() === "") continue;
    seen.add(key);
    renamed.set(c.key, key);
    const misKeys = new Set<string>();
    kept.push({
      planned: {
        key,
        name: c.name.trim(),
        description: c.description.trim(),
        prerequisite_keys: [],
        difficulty: Math.min(5, Math.max(1, Math.round(c.difficulty))),
        misconceptions: c.misconceptions.flatMap((m) => {
          const mk = kebab(m.key);
          if (mk === "" || misKeys.has(mk) || m.description.trim() === "") return [];
          misKeys.add(mk);
          return [{ key: mk, description: m.description.trim() }];
        }),
      },
      topic: Number.isInteger(c.outline_topic) && c.outline_topic >= 1 && c.outline_topic <= topicCount ? c.outline_topic : null,
      wanted: c.prerequisite_keys.map((k) => renamed.get(k) ?? kebab(k)),
    });
  }
  if (kept.length < MIN_MODULE_CONCEPTS) return { ok: false, code: "too_few_concepts" };
  if (kept.length > MAX_MODULE_CONCEPTS) return { ok: false, code: "too_many_concepts" };

  // Prerequisites that name a concept listed later resolve after every key is known, so rename again.
  const edges = new Map<string, string[]>(kept.map((k) => [k.planned.key, []]));
  const reaches = (from: string, target: string): boolean => {
    const stack = [from];
    const visited = new Set<string>();
    while (stack.length > 0) {
      const at = stack.pop();
      if (at === undefined || visited.has(at)) continue;
      if (at === target) return true;
      visited.add(at);
      stack.push(...(edges.get(at) ?? []));
    }
    return false;
  };
  for (const k of kept) {
    for (const want of k.wanted) {
      const p = seen.has(want) ? want : (renamed.get(want) ?? want);
      const mine = edges.get(k.planned.key) ?? [];
      if (!seen.has(p) || p === k.planned.key || mine.includes(p)) continue;
      // Adding k -> p closes a cycle exactly when p already (transitively) requires k.
      if (reaches(p, k.planned.key)) continue;
      mine.push(p);
      edges.set(k.planned.key, mine);
    }
    k.planned.prerequisite_keys = edges.get(k.planned.key) ?? [];
  }

  // Outline order; a concept the planner added sits with the topic before it.
  let last = 0;
  const ordered = kept
    .map((k, i) => {
      if (k.topic !== null) last = k.topic;
      return { k, at: last, i };
    })
    .sort((a, b) => a.at - b.at || a.i - b.i)
    .map((x) => x.k);

  return {
    ok: true,
    concepts: ordered.map((k) => k.planned),
    outlineTopics: new Map(ordered.map((k) => [k.planned.key, k.topic])),
  };
}

/** New concepts one growth may add (CD-008): a drop is a few pictures, so a handful of topics is the most it can justify. */
export const MAX_GROWTH_CONCEPTS = 8;

export type GrowthPlan = { ok: true; concepts: PlannedConcept[] } | { ok: false; code: "refused" };

/**
 * Code decides what the map gains (D-5). Keys are made safe and must be new (a key already in the map, or listed twice, is
 * dropped), a prerequisite may only name an existing or another new concept, an edge that would close a cycle among the
 * new concepts is dropped (an existing concept never depends on a new one, so cycles can only form among new ones), and
 * at most `MAX_GROWTH_CONCEPTS` / the remaining `room` are kept, first listed first. No minimum: nothing new is fine.
 */
export function validateGrowthPlan(output: ModulePlannerOutput["result"], existingKeys: ReadonlySet<string>, room: number): GrowthPlan {
  if (output.refusal.trim() !== "") return { ok: false, code: "refused" };
  const limit = Math.max(0, Math.min(MAX_GROWTH_CONCEPTS, room));
  const seen = new Set<string>();
  const renamed = new Map<string, string>();
  const kept: { planned: PlannedConcept; wanted: string[] }[] = [];
  for (const c of output.concepts) {
    if (kept.length >= limit) break;
    const key = kebab(c.key) || kebab(c.name);
    if (key === "" || seen.has(key) || existingKeys.has(key) || c.name.trim() === "" || c.description.trim() === "") continue;
    seen.add(key);
    renamed.set(c.key, key);
    const misKeys = new Set<string>();
    kept.push({
      planned: {
        key,
        name: c.name.trim(),
        description: c.description.trim(),
        prerequisite_keys: [],
        difficulty: Math.min(5, Math.max(1, Math.round(c.difficulty))),
        misconceptions: c.misconceptions.flatMap((m) => {
          const mk = kebab(m.key);
          if (mk === "" || misKeys.has(mk) || m.description.trim() === "") return [];
          misKeys.add(mk);
          return [{ key: mk, description: m.description.trim() }];
        }),
      },
      wanted: c.prerequisite_keys.map((k) => renamed.get(k) ?? kebab(k)),
    });
  }
  const edges = new Map<string, string[]>(kept.map((k) => [k.planned.key, []]));
  const reaches = (from: string, target: string): boolean => {
    const stack = [from];
    const visited = new Set<string>();
    while (stack.length > 0) {
      const at = stack.pop();
      if (at === undefined || visited.has(at)) continue;
      if (at === target) return true;
      visited.add(at);
      stack.push(...(edges.get(at) ?? []));
    }
    return false;
  };
  for (const k of kept) {
    const mine = edges.get(k.planned.key) ?? [];
    for (const want of k.wanted) {
      const p = seen.has(want) ? want : (renamed.get(want) ?? want);
      if (p === k.planned.key || mine.includes(p) || (!seen.has(p) && !existingKeys.has(p))) continue;
      if (seen.has(p) && reaches(p, k.planned.key)) continue;
      mine.push(p);
    }
    edges.set(k.planned.key, mine);
    k.planned.prerequisite_keys = mine;
  }
  return { ok: true, concepts: kept.map((k) => k.planned) };
}

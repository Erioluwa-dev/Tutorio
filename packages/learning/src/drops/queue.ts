import type { MasteryState } from "@tutorio/core";
import { isBelowDeveloping } from "./analyse";

export type DropQueueReason = "revise_first" | "covered" | "extra";

export interface DropQueueItem {
  conceptId: string;
  name: string;
  /** Shared concepts start a module session; a student's own extra topic starts an overlay session. */
  kind: "shared" | "overlay";
  reason: DropQueueReason;
  state: MasteryState;
  done: boolean;
}

export interface DropQueue {
  items: DropQueueItem[];
  /** The first item that is not done. */
  next: DropQueueItem | null;
  /** There was something to learn and all of it is done. An empty queue is not "finished". */
  finished: boolean;
}

interface Named {
  conceptId: string;
  name: string;
}

export interface DropQueueFacts {
  /** What the class leaned on, in map order. */
  assumed: readonly Named[];
  /** What the class covered, in map order. */
  covered: readonly Named[];
  /** Accepted extra topics, in the order they were accepted. */
  extras: readonly Named[];
  prerequisites: readonly { conceptId: string; prerequisiteId: string }[];
  /** A concept with no entry is UNKNOWN. */
  mastery: ReadonlyMap<string, MasteryState>;
}

/** "Done" is the policy's bar for moving on (PROFICIENT or MASTERED), so the queue and the next-action policy never disagree. */
const isDone = (state: MasteryState): boolean => state === "PROFICIENT" || state === "MASTERED";

/**
 * Prerequisites first, ties and unrelated concepts in input order. A cycle cannot be sorted, so whatever is left
 * once no free concept remains is appended in input order: the queue always holds every concept exactly once.
 */
function byPrerequisite(items: readonly Named[], pairs: DropQueueFacts["prerequisites"]): Named[] {
  const inGroup = new Set(items.map((i) => i.conceptId));
  const waitingOn = new Map<string, Set<string>>();
  for (const i of items) waitingOn.set(i.conceptId, new Set());
  for (const p of pairs) {
    if (p.conceptId !== p.prerequisiteId && inGroup.has(p.conceptId) && inGroup.has(p.prerequisiteId)) waitingOn.get(p.conceptId)?.add(p.prerequisiteId);
  }
  const out: Named[] = [];
  const placed = new Set<string>();
  while (out.length < items.length) {
    const free = items.find((i) => !placed.has(i.conceptId) && [...(waitingOn.get(i.conceptId) ?? [])].every((p) => placed.has(p)));
    // Stuck on a cycle: take the earliest remaining one, then carry on sorting what it unblocks.
    const pick = free ?? items.find((i) => !placed.has(i.conceptId));
    if (pick === undefined) break;
    placed.add(pick.conceptId);
    out.push(pick);
  }
  return out;
}

export function buildDropQueue(facts: DropQueueFacts): DropQueue {
  const stateOf = (id: string): MasteryState => facts.mastery.get(id) ?? "UNKNOWN";
  const seen = new Set<string>();
  const items: DropQueueItem[] = [];
  const add = (list: readonly Named[], kind: DropQueueItem["kind"], reason: DropQueueReason): void => {
    for (const n of list) {
      if (seen.has(n.conceptId)) continue;
      seen.add(n.conceptId);
      const state = stateOf(n.conceptId);
      items.push({ conceptId: n.conceptId, name: n.name, kind, reason, state, done: isDone(state) });
    }
  };
  // An assumed concept the student has since got to developing no longer needs revising first.
  add(byPrerequisite(facts.assumed.filter((a) => isBelowDeveloping(facts.mastery.get(a.conceptId))), facts.prerequisites), "shared", "revise_first");
  add(byPrerequisite(facts.covered, facts.prerequisites), "shared", "covered");
  add(facts.extras, "overlay", "extra");
  const next = items.find((i) => !i.done) ?? null;
  return { items, next, finished: items.length > 0 && next === null };
}

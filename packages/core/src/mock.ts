import type { MasteryState } from "./mastery";
import { MASTERY_ESTIMATE, studyPriority } from "./blueprint";

export interface MockConceptWeight { conceptId: string; weight: number }
export interface MockCandidate { questionId: string; conceptId: string; marks: number; lastSeenAt?: number | null }

/** Allocate at most `n` questions in proportion to exam weights. Scarce concepts release their unused places. */
export function allocateMock(weights: readonly MockConceptWeight[], available: readonly MockCandidate[], n: number): MockCandidate[] {
  const cap = Math.min(40, Math.max(0, Math.floor(n)));
  const candidates = new Map<string, MockCandidate[]>();
  for (const item of available) candidates.set(item.conceptId, [...(candidates.get(item.conceptId) ?? []), item]);
  for (const rows of candidates.values()) rows.sort((a,b) => (a.lastSeenAt ?? -Infinity) - (b.lastSeenAt ?? -Infinity) || a.questionId.localeCompare(b.questionId));
  const concepts = [...weights].sort((a,b) => a.conceptId.localeCompare(b.conceptId));
  const assigned = new Map(concepts.map(c => [c.conceptId, 0]));
  let left = Math.min(cap, available.length);
  while (left > 0) {
    const eligible = concepts.filter(c => (assigned.get(c.conceptId) ?? 0) < (candidates.get(c.conceptId)?.length ?? 0));
    if (!eligible.length) break;
    const totalWeight = eligible.reduce((s,c) => s + Math.max(0,c.weight),0);
    const shares = eligible.map(c => ({ id:c.conceptId, exact:left * (totalWeight === 0 ? 1 / eligible.length : Math.max(0,c.weight) / totalWeight) }));
    let used = 0;
    for (const x of shares) { const v=Math.min((candidates.get(x.id)?.length ?? 0)-(assigned.get(x.id)??0), Math.floor(x.exact)); assigned.set(x.id,(assigned.get(x.id)??0)+v); used+=v; }
    left -= used;
    if (!left) break;
    const ranked = shares.map(x=>({...x,rem:x.exact-Math.floor(x.exact)})).sort((a,b)=>b.rem-a.rem||a.id.localeCompare(b.id));
    let extra=0;
    for (const x of ranked) { if (!left) break; if ((assigned.get(x.id)??0) < (candidates.get(x.id)?.length??0)) {assigned.set(x.id,(assigned.get(x.id)??0)+1);left--;extra++;} }
    if (!used && !extra) break;
  }
  return concepts.flatMap(c => (candidates.get(c.conceptId) ?? []).slice(0, assigned.get(c.conceptId) ?? 0)).slice(0,cap);
}

export interface MockConceptResult { conceptId: string; label?:string; markShare: number; score: number; maxScore: number; mastery: MasteryState }
export interface MockReadiness { overall:number; concepts:{conceptId:string;label:string;readiness:number;weight:number}[] }
export interface MockPlan { topics:{conceptId:string;label:string;sessions:number}[]; anotherMockInDays:number }
export interface MockResult { score:number;maxScore:number;percentage:number;timeUsedSec:number;readiness:MockReadiness;plan:MockPlan }
export function mockReadiness(rows: readonly MockConceptResult[]): MockReadiness {
  const concepts:MockReadiness["concepts"] = rows.map(r => ({ conceptId:r.conceptId,label:r.label??r.conceptId,readiness: 0.6*(r.maxScore>0?r.score/r.maxScore:0)+0.4*MASTERY_ESTIMATE[r.mastery], weight:r.markShare }));
  const total = concepts.reduce((s,c)=>s+c.weight,0);
  return { overall: total ? concepts.reduce((s,c)=>s+c.readiness*c.weight,0)/total : 0, concepts };
}

export function mockPlan(concepts: readonly {conceptId:string; label?:string; weight:number; readiness:number; mastery:MasteryState}[], daysToExam?:number|null): MockPlan {
  return { topics: [...concepts].sort((a,b)=>studyPriority(b.weight,b.mastery)-studyPriority(a.weight,a.mastery)||a.conceptId.localeCompare(b.conceptId)).slice(0,3).map(c=>({conceptId:c.conceptId,label:c.label??c.conceptId,sessions:Math.ceil((1-c.readiness)*4)})), anotherMockInDays: daysToExam == null ? 7 : Math.max(1,Math.ceil(daysToExam/2)) };
}

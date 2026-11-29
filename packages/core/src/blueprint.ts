import type { MasteryState } from "./mastery";
import type { PastItemType } from "./key-status";

export interface BlueprintItem {
  questionId: string;
  conceptIds: readonly string[];
  marks: number | null;
  itemType: PastItemType;
  year: number | null;
  paperKey: string;
}

export interface ConceptBlueprint {
  conceptId: string;
  papers: number;
  appearances: number;
  totalMarks: number;
  /** Fraction of the selected papers' available marks, or question-count share when marks are sparse. */
  markShare: number;
  /** Effective mark/count contribution by past-paper item style. */
  styles: Partial<Record<PastItemType, number>>;
  lastYear: number | null;
  weight: number;
}

export const MASTERY_ESTIMATE: Readonly<Record<MasteryState, number>> = {
  UNKNOWN: 0,
  INTRODUCED: 0.1,
  REGRESSED: 0.3,
  DEVELOPING: 0.4,
  PROFICIENT: 0.8,
  MASTERED: 0.95,
};

interface PaperRank { paperKey: string; year: number | null }
interface ConceptAccumulator {
  papers: Set<string>;
  appearances: number;
  totalMarks: number;
  shareContribution: number;
  styles: Partial<Record<PastItemType, number>>;
  lastYear: number | null;
}

/**
 * Builds an auditable exam weighting from the most recent visible papers. Years sort newest first and unknown years
 * come last. An item touching multiple concepts divides its marks (or count proxy) evenly among those concepts. In
 * count mode `totalMarks` still reports only printed marks; shares and styles use item counts. In marks mode, a paper
 * with no printed marks uses the mean of known marks from the selected papers, since it has no within-paper mean.
 */
export function computeBlueprint(
  items: readonly BlueprintItem[],
  conceptIds: readonly string[],
  opts: { recentPapers?: number } = {},
): { concepts: ConceptBlueprint[]; papers: number; basis: "marks" | "count" | "syllabus_only" } {
  const ids = [...new Set(conceptIds)];
  const limit = Math.max(0, Math.floor(opts.recentPapers ?? 5));
  const years = new Map<string, number | null>();
  for (const item of items) {
    const prior = years.get(item.paperKey);
    if (!years.has(item.paperKey) || (item.year !== null && (prior == null || item.year > prior))) {
      years.set(item.paperKey, item.year);
    }
  }
  const orderedPapers: PaperRank[] = [...years].map(([paperKey, year]) => ({ paperKey, year })).sort((a, b) => {
    if (a.year === null && b.year !== null) return 1;
    if (a.year !== null && b.year === null) return -1;
    if (a.year !== null && b.year !== null && a.year !== b.year) return b.year - a.year;
    return a.paperKey.localeCompare(b.paperKey);
  });
  const selected = new Set(orderedPapers.slice(0, limit).map((paper) => paper.paperKey));
  const recent = items.filter((item) => selected.has(item.paperKey));
  const markedCount = recent.filter((item) => item.marks !== null && Number.isFinite(item.marks) && item.marks > 0).length;
  const basis = recent.length === 0 ? "syllabus_only" : markedCount * 2 >= recent.length ? "marks" : "count";
  const byPaper = new Map<string, BlueprintItem[]>();
  for (const item of recent) byPaper.set(item.paperKey, [...(byPaper.get(item.paperKey) ?? []), item]);
  const paperAverages = new Map<string, number>();
  const allMarked = recent.flatMap((item) => item.marks !== null && Number.isFinite(item.marks) && item.marks > 0 ? [item.marks] : []);
  const overallAverage = allMarked.length === 0 ? 0 : allMarked.reduce((sum, mark) => sum + mark, 0) / allMarked.length;
  for (const [paperKey, paperItems] of byPaper) {
    const marked = paperItems.flatMap((item) => item.marks !== null && Number.isFinite(item.marks) && item.marks > 0 ? [item.marks] : []);
    if (marked.length > 0) paperAverages.set(paperKey, marked.reduce((sum, mark) => sum + mark, 0) / marked.length);
  }

  const accum = new Map<string, ConceptAccumulator>(ids.map((id) => [id, {
    papers: new Set<string>(), appearances: 0, totalMarks: 0, shareContribution: 0, styles: {}, lastYear: null,
  }]));
  let totalContribution = 0;
  for (const item of recent) {
    const attached = [...new Set(item.conceptIds)].filter((id) => accum.has(id));
    if (attached.length === 0) continue;
    const knownMarks = item.marks !== null && Number.isFinite(item.marks) && item.marks > 0 ? item.marks : 0;
    const effectiveMarks = basis === "marks" ? (knownMarks || paperAverages.get(item.paperKey) || overallAverage) : knownMarks;
    const effective = basis === "count" ? 1 : effectiveMarks;
    const share = effective / attached.length;
    totalContribution += effective;
    for (const id of attached) {
      const row = accum.get(id);
      if (!row) continue;
      row.papers.add(item.paperKey);
      row.appearances += 1;
      row.totalMarks += effectiveMarks / attached.length;
      row.shareContribution += share;
      row.styles[item.itemType] = (row.styles[item.itemType] ?? 0) + share;
      if (item.year !== null && (row.lastYear === null || item.year > row.lastYear)) row.lastYear = item.year;
    }
  }
  const prior = ids.length === 0 ? 0 : 1 / ids.length;
  const concepts = ids.map((conceptId) => {
    const row = accum.get(conceptId);
    if (row === undefined) throw new Error(`missing blueprint concept ${conceptId}`);
    const markShare = totalContribution === 0 ? prior : row.shareContribution / totalContribution;
    return {
      conceptId,
      papers: row.papers.size,
      appearances: row.appearances,
      totalMarks: row.totalMarks,
      markShare,
      styles: row.styles,
      lastYear: row.lastYear,
      weight: totalContribution === 0 ? prior : 0.8 * markShare + 0.2 * prior,
    };
  });
  return { concepts, papers: selected.size, basis: totalContribution === 0 ? "syllabus_only" : basis };
}

export function studyPriority(weight: number, state: MasteryState): number {
  return weight * (1 - MASTERY_ESTIMATE[state]);
}

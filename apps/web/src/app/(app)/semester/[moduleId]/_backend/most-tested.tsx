import { getDb, getModules } from "@/lib/server";
import type { MasteryState } from "@tutorio/core";
import { moduleBlueprint } from "@tutorio/learning";
import { MasteryBadge } from "../../../_components/mastery-badge";
import { StudyButton } from "./map-controls";

interface MostTestedConcept {
  conceptId: string;
  name: string;
  state: MasteryState;
  markShare: number;
  papers: number;
  lastYear: number | null;
}

interface MostTestedViewProps {
  moduleId: string;
  papers: number;
  basis: "marks" | "count" | "syllabus_only";
  testedConcepts: MostTestedConcept[];
  topConcepts: MostTestedConcept[];
}

export function readinessCounts(concepts: ReadonlyArray<Pick<MostTestedConcept, "state">>): { ready: number; tested: number } {
  return {
    ready: concepts.filter((concept) => concept.state === "PROFICIENT" || concept.state === "MASTERED").length,
    tested: concepts.length,
  };
}

/** Presentation for a learner's confirmed paper data and map mastery only. */
export function MostTestedView({ moduleId, papers, basis, testedConcepts, topConcepts }: MostTestedViewProps) {
  const { ready, tested } = readinessCounts(testedConcepts);
  return (
    <section aria-labelledby="most-tested-heading" data-testid="most-tested">
      <h2 id="most-tested-heading">Most tested, from {papers} past {papers === 1 ? "paper" : "papers"}</h2>
      {papers === 0 ? (
        <p>No confirmed past papers yet. Upload and confirm one to see which concepts have appeared.</p>
      ) : testedConcepts.length === 0 ? (
        <p>There are no confirmed past-paper questions linked to concepts yet.</p>
      ) : (
        <>
          <section className="module-readiness" aria-labelledby="readiness-heading" data-testid="module-readiness">
            <h3 id="readiness-heading">Exam readiness</h3>
            <p><strong>{ready} of {tested}</strong> tested {tested === 1 ? "concept is" : "concepts are"} proficient or mastered.</p>
            <p className="help">Based on your mastery of concepts linked to confirmed past-paper questions.</p>
          </section>
          <ol className="most-tested-list">
            {topConcepts.map((concept) => (
              <li className="most-tested-row" key={concept.conceptId}>
                <div className="most-tested-copy">
                  <h3>{concept.name}</h3>
                  <p className="most-tested-meta">
                    <span>{(concept.markShare * 100).toFixed(1)}% {basis === "marks" ? "of marks" : "of questions"}</span>
                    <span>Seen in {concept.papers} {concept.papers === 1 ? "paper" : "papers"}</span>
                    {concept.lastYear !== null && <span>Last year {concept.lastYear}</span>}
                    <MasteryBadge state={concept.state} />
                  </p>
                </div>
                <StudyButton moduleId={moduleId} conceptId={concept.conceptId} title={concept.name} label="Practise" secondary />
              </li>
            ))}
          </ol>
        </>
      )}
    </section>
  );
}

/** Shows only concepts attached to this learner's visible, confirmed past-paper questions. */
export async function MostTestedSection({ moduleId, userId }: { moduleId: string; userId: string }) {
  const [blueprint, map] = await Promise.all([
    moduleBlueprint(getDb(), userId, moduleId),
    getModules().getModuleMap(userId, moduleId),
  ]);
  if (!map.ok) return null;
  const concepts = map.value.status === "ready" ? map.value.concepts : [];
  const conceptById = new Map(concepts.map((concept, position) => [concept.conceptId, { ...concept, position }]));
  const ordered = blueprint.concepts
    .filter((concept) => concept.appearances > 0 && conceptById.has(concept.conceptId))
    .sort((a, b) => b.weight - a.weight || (conceptById.get(a.conceptId)?.position ?? 0) - (conceptById.get(b.conceptId)?.position ?? 0));
  const view = ordered.flatMap((concept) => {
    const mapped = conceptById.get(concept.conceptId);
    return mapped === undefined ? [] : [{
      conceptId: concept.conceptId,
      name: mapped.name,
      state: mapped.state,
      markShare: concept.markShare,
      papers: concept.papers,
      lastYear: concept.lastYear,
    }];
  });

  return <MostTestedView moduleId={moduleId} papers={blueprint.papers} basis={blueprint.basis} testedConcepts={view} topConcepts={view.slice(0, 5)} />;
}

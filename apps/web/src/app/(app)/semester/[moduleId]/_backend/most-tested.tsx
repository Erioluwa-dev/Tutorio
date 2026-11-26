import { getDb, getModules } from "@/lib/server";
import { moduleBlueprint } from "@tutorio/learning";
import { MasteryBadge } from "../../../_components/mastery-badge";
import { StudyButton } from "./map-controls";

/** Shows only concepts attached to this learner's visible, confirmed past-paper questions. */
export async function MostTestedSection({ moduleId, userId }: { moduleId: string; userId: string }) {
  const [blueprint, map] = await Promise.all([
    moduleBlueprint(getDb(), userId, moduleId),
    getModules().getModuleMap(userId, moduleId),
  ]);
  if (!map.ok) return null;
  const concepts = map.value.status === "ready" ? map.value.concepts : [];
  const conceptById = new Map(concepts.map((concept, position) => [concept.conceptId, { ...concept, position }]));
  const top = blueprint.concepts
    .filter((concept) => concept.appearances > 0 && conceptById.has(concept.conceptId))
    .sort((a, b) => b.weight - a.weight || (conceptById.get(a.conceptId)?.position ?? 0) - (conceptById.get(b.conceptId)?.position ?? 0))
    .slice(0, 5);

  return (
    <section aria-labelledby="most-tested-heading" data-testid="most-tested">
      <h2 id="most-tested-heading">Most tested, from {blueprint.papers} past {blueprint.papers === 1 ? "paper" : "papers"}</h2>
      {blueprint.papers === 0 ? (
        <p>No confirmed past papers yet. Upload and confirm one to see which concepts have appeared.</p>
      ) : top.length === 0 ? (
        <p>There are no confirmed past-paper questions linked to concepts yet.</p>
      ) : (
        <ol className="plain">
          {top.map((concept) => {
            const mapped = conceptById.get(concept.conceptId);
            if (mapped === undefined) return null;
            return (
              <li key={concept.conceptId}>
                <h3>{mapped.name}</h3>
                <p>
                  <span>{(concept.markShare * 100).toFixed(1)}% {blueprint.basis === "marks" ? "of marks" : "of questions"}</span>
                  <span> | Appeared in {concept.papers} {concept.papers === 1 ? "paper" : "papers"}</span>
                  <span> | Last year {concept.lastYear ?? "not identified"}</span>
                  <span> | <MasteryBadge state={mapped.state} /></span>
                </p>
                <StudyButton moduleId={moduleId} conceptId={concept.conceptId} title={mapped.name} label="Practise" secondary />
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

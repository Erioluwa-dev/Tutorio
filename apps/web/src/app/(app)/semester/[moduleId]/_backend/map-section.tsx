import { getModuleForUser } from "@tutorio/db";
import { getDb, getModules } from "@/lib/server";
import { MasteryBadge } from "../../../_components/mastery-badge";
import { BuildMapButton, StudyButton } from "./map-controls";
import { LanguageChoice } from "./language-choice";

const GENERATION_TEXT = { pending: "", generating: "Preparing questions", ready: "Questions ready", failed: "Couldn't prepare questions yet" } as const;

const time = (iso: string): string => new Date(iso).toISOString().slice(11, 16);

/** The module's concept map: build button, building status, refusal, or the concept list with "Study" buttons. Plain markup. */
export async function ModuleMapSection({ moduleId, userId }: { moduleId: string; userId: string }) {
  const result = await getModules().getModuleMap(userId, moduleId);
  if (!result.ok) return null;
  const map = result.value;
  const mod = await getModuleForUser(getDb(), userId, moduleId);
  const title = mod === null ? "this course" : `${mod.code} ${mod.title}`;

  return (
    <div data-testid="course-map">
      <h2 id="course-map-heading">Course map</h2>
      {map.languages.length > 1 && <LanguageChoice moduleId={moduleId} selected={map.selectedLanguage} />}
      {map.status === "refused" && map.refusal !== null && (
        <p role="status" data-testid="map-refused">
          {map.refusal.message}
        </p>
      )}
      {map.status === "building" && (
        <>
          <p>We&apos;re building the map of concepts for this course.</p>
          <BuildMapButton moduleId={moduleId} resumeJobId={map.jobId} label="Build the course map" />
        </>
      )}
      {/* A student's own course has no outline to build from: its map grows from the classes they add (D-43). */}
      {map.status === "none" && mod !== null && mod.ownerUserId !== null && <p>Add a class and we will build this course&apos;s topics from it.</p>}
      {map.status === "none" && (mod === null || mod.ownerUserId === null) && (
        <>
          <p>Turn this course&apos;s outline into a map of concepts you can study one at a time. It is built once and shared by everyone taking the course.</p>
          {map.lastFailure !== null && (
            <p role="status" className="muted">
              The last try didn&apos;t work. You can try again after {time(map.lastFailure.retryAt)} UTC.
            </p>
          )}
          <BuildMapButton moduleId={moduleId} resumeJobId={null} label="Build the course map" />
        </>
      )}
      {map.status === "ready" && (
        <>
          <p>
            {map.concepts.length} concepts, in the order the course teaches them.
          </p>
          <StudyButton moduleId={moduleId} conceptId={null} title={title} label="Study this course" />
          <ol className="plain" data-testid="concept-list">
            {map.concepts.map((c) => (
              <li key={c.conceptId}>
                <h3>{c.name}</h3>
                <p>
                  <MasteryBadge state={c.state} />
                  {GENERATION_TEXT[c.generation] !== "" && <span className="muted"> · {GENERATION_TEXT[c.generation]}</span>}
                </p>
                <p className="muted">{c.description}</p>
                {c.buildsOn.length > 0 && <p className="muted">Builds on {c.buildsOn.join(" and ")}</p>}
                <StudyButton moduleId={moduleId} conceptId={c.conceptId} title={c.name} label="Study" secondary />
              </li>
            ))}
          </ol>
        </>
      )}
    </div>
  );
}

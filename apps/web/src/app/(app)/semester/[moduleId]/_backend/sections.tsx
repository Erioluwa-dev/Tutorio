import type { ReactNode } from "react";
import { ModuleNotesSection } from "../notes/_backend/module-notes-section";
import { PapersSection } from "../papers/_backend/papers-section";
import { ModuleMapSection } from "./map-section";
import { MarkSchemeLinkSection } from "./mark-scheme-link";
import { AssignmentsSection } from "./assignments-section";
import { MostTestedSection } from "./most-tested";

/** A backend-owned section of the course page. Each task adds one entry (docs/14, rule 4). */
export interface ModuleSection {
  id: string;
  render: (moduleId: string, userId: string) => ReactNode | Promise<ReactNode>;
}

/** Only builds the element: the section loads its own data when React renders it, so the registry itself touches nothing. */
function courseMap(moduleId: string, userId: string): ReactNode {
  return <ModuleMapSection moduleId={moduleId} userId={userId} />;
}

function pastPapers(moduleId: string, userId: string): ReactNode {
  return <PapersSection moduleId={moduleId} userId={userId} />;
}

export const moduleSections: ModuleSection[] = [
  { id: "course-map", render: courseMap },
  { id: "past-papers", render: pastPapers },
  { id: "module-notes", render: (moduleId, userId) => <ModuleNotesSection moduleId={moduleId} userId={userId} /> },
  { id: "mark-schemes", render: (moduleId, userId) => <MarkSchemeLinkSection moduleId={moduleId} userId={userId} /> },
  { id: "assignments", render: (moduleId, userId) => <AssignmentsSection moduleId={moduleId} userId={userId} /> },
  { id: "most-tested", render: (moduleId, userId) => <MostTestedSection moduleId={moduleId} userId={userId} /> },
];

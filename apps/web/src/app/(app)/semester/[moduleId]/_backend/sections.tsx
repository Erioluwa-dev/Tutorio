import type { ReactNode } from "react";
import { getDb } from "@/lib/server";
import { getModule } from "@tutorio/db";
import { ModuleMapSection } from "./map-section";

/** A backend-owned section of the course page. Each task adds one entry (docs/14, rule 4). */
export interface ModuleSection {
  id: string;
  render: (moduleId: string, userId: string) => ReactNode | Promise<ReactNode>;
}

async function courseMap(moduleId: string, userId: string): Promise<ReactNode> {
  const mod = await getModule(getDb(), moduleId);
  return <ModuleMapSection moduleId={moduleId} userId={userId} title={mod === null ? "this course" : `${mod.code} ${mod.title}`} />;
}

export const moduleSections: ModuleSection[] = [{ id: "course-map", render: courseMap }];

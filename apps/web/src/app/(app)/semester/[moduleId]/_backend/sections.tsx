import type { ReactNode } from "react";

/** A backend-owned section of the course page. Each task adds one entry (docs/14, rule 4). */
export interface ModuleSection {
  id: string;
  render: (moduleId: string, userId: string) => ReactNode | Promise<ReactNode>;
}

export const moduleSections: ModuleSection[] = [];

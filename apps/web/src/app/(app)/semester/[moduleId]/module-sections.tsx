import type { ReactNode } from "react";
import type { ModuleSection } from "./_backend/sections";

/**
 * Renders the backend-owned sections of the course page (`_backend/sections.tsx`), in registry order, each in its own
 * `<section>`. A render may be async; they run together and keep their order.
 */
export async function renderModuleSections(sections: readonly ModuleSection[], moduleId: string, userId: string): Promise<ReactNode[]> {
  const nodes = await Promise.all(sections.map(async (s) => Promise.resolve(s.render(moduleId, userId))));
  return sections.map((s, i) => (
    <section key={s.id} className="module-backend" data-section={s.id}>
      {nodes[i]}
    </section>
  ));
}

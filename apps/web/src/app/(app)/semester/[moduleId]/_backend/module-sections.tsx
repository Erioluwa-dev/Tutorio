import { moduleSections } from "./sections";

/** Renders every registered section of the course page, in registry order. */
export async function ModuleSections({ moduleId, userId }: { moduleId: string; userId: string }) {
  const rendered = await Promise.all(moduleSections.map(async (s) => ({ id: s.id, node: await s.render(moduleId, userId) })));
  return (
    <>
      {rendered.map((s) => (
        <div key={s.id} data-section={s.id}>
          {s.node}
        </div>
      ))}
    </>
  );
}

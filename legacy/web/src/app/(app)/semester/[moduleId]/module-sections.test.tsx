import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { ModuleSection } from "./_backend/sections";
import { moduleSections } from "./_backend/sections";
import { renderModuleSections } from "./module-sections";

describe("course page backend sections", () => {
  test("a registered section renders in its own <section>, in registry order, with the module and user ids", async () => {
    const sections: ModuleSection[] = [
      { id: "first", render: (moduleId, userId) => <p>first for {moduleId} by {userId}</p> },
      { id: "second", render: async () => Promise.resolve(<p>second, async</p>) },
    ];
    const html = renderToStaticMarkup(<>{await renderModuleSections(sections, "m1", "u1")}</>);
    expect(html).toContain('<section class="module-backend" data-section="first"><p>first for m1 by u1</p></section>');
    expect(html).toContain('<section class="module-backend" data-section="second"><p>second, async</p></section>');
    expect(html.indexOf("first")).toBeLessThan(html.indexOf("second"));
  });

  test("the registry renders without error as it stands", async () => {
    const nodes = await renderModuleSections(moduleSections, "m1", "u1");
    expect(nodes).toHaveLength(moduleSections.length);
  });
});

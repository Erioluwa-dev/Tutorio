import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { ModuleSheetContent } from "@tutorio/core";
import type { DropNotesService } from "@tutorio/learning";
import { dropNotesExport } from "@/lib/drops-actions";
import { DropNotesBody } from "./_backend/drop-notes-body";

const content: ModuleSheetContent = {
  title: "Week 3 notes",
  fallback: false,
  sections: [
    { heading: "Trees", points: [{ text: "A tree has a root.", cite: [1] }] },
    { heading: "Not in your class material", points: [{ text: "Balanced trees keep lookups fast.", cite: [] }] },
  ],
  selfCheck: ["What is a root?"],
  citations: [{ n: 1, uploadId: "u1", pageFrom: null, pageTo: null, label: "Tue 3 Nov class, picture 4" }],
} as unknown as ModuleSheetContent;

describe("class notes body", () => {
  test("renders points with citation marks and the citation label", () => {
    const html = renderToStaticMarkup(<DropNotesBody content={content} stale={false} />);
    expect(html).toContain("A tree has a root. [1]");
    expect(html).toContain("What is a root?");
    expect(html).toContain("Uploaded sources");
    expect(html).toContain("/materials/u1/file");
  });

  test("sets the tutor's additions apart and says who added them", () => {
    const html = renderToStaticMarkup(<DropNotesBody content={content} stale={false} />);
    expect(html).toContain("panel drop-notes-extra");
    expect(html).toContain("Added by your tutor");
    expect(html.match(/drop-notes-extra"/g)?.length).toBe(1);
  });

  test("says when the class changed since the notes were made", () => {
    expect(renderToStaticMarkup(<DropNotesBody content={content} stale />)).toContain("Your class changed since these notes were made");
    expect(renderToStaticMarkup(<DropNotesBody content={content} stale={false} />)).not.toContain("Your class changed");
  });
});

describe("class notes export", () => {
  const svc = (result: Awaited<ReturnType<DropNotesService["exportMarkdown"]>>) => ({ exportMarkdown: () => Promise.resolve(result) });

  test("sends the Markdown as a private download", async () => {
    const res = await dropNotesExport(svc({ ok: true, value: { title: "Week 3 notes", markdown: "# Week 3 notes" } }), "u", "d1");
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("# Week 3 notes");
    expect(res.headers.get("Content-Disposition")).toContain("attachment");
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
  });

  test("another student's class and a class without notes are both 404", async () => {
    const res = await dropNotesExport(svc({ ok: false, error: { code: "not_found", message: "class not found" } }), "other", "d1");
    expect(res.status).toBe(404);
  });
});

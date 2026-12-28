import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { MATERIAL_KINDS, MATERIAL_KIND_LABELS } from "@tutorio/core";
import type { FormState } from "@/lib/learning-actions";
import { KindTiles, kindHint, MATERIAL_KIND_HINTS, UploadForm } from "./material-forms";

const noop = (): void => undefined;
const action = async (): Promise<FormState> => Promise.resolve({ error: null });

/** Every <input ...> tag in the markup. */
const inputs = (html: string): string[] => [...html.matchAll(/<input[^>]*>/g)].map((m) => m[0]);

describe("kind tiles", () => {
  const html = renderToStaticMarkup(<KindTiles value="past_paper" suggested="past_paper" onChange={noop} />);
  const radios = inputs(html).filter((i) => i.includes('type="radio"'));

  test("is a real radio group: one native radio per kind, all sharing name=kind, inside a fieldset with a legend", () => {
    expect(radios).toHaveLength(MATERIAL_KINDS.length);
    for (const r of radios) expect(r).toContain('name="kind"');
    for (const k of MATERIAL_KINDS) expect(html).toContain(`value="${k}"`);
    expect(html).toMatch(/<fieldset[^>]*>\s*<legend>What is this file\?<\/legend>/);
  });

  test("keyboard operable: every radio is a native, focusable input wrapped by its tile label (arrow keys move the choice)", () => {
    for (const r of radios) {
      expect(r).not.toContain("disabled");
      expect(r).not.toContain("tabindex");
      expect(r).not.toContain("hidden");
      expect(r).not.toContain('aria-hidden="true"');
    }
    // Each label wraps exactly its input, so clicking or tapping anywhere on the tile chooses it.
    expect(html.match(/<label class="kind-tile"><input type="radio"/g)).toHaveLength(MATERIAL_KINDS.length);
  });

  test("exactly the chosen kind is checked", () => {
    const checked = radios.filter((r) => r.includes("checked"));
    expect(checked).toHaveLength(1);
    expect(checked[0]).toContain('value="past_paper"');
    const other = renderToStaticMarkup(<KindTiles value="timetable" suggested={null} onChange={noop} />);
    const otherChecked = inputs(other).filter((r) => r.includes("checked"));
    expect(otherChecked).toHaveLength(1);
    expect(otherChecked[0]).toContain('value="timetable"');
  });

  test("each tile shows its label and a one-line hint that says what the file is, not a feature we lack", () => {
    for (const k of MATERIAL_KINDS) {
      expect(html).toContain(MATERIAL_KIND_LABELS[k]);
      expect(html).toContain(MATERIAL_KIND_HINTS[k]);
    }
    for (const hint of Object.values(MATERIAL_KIND_HINTS)) expect(hint).not.toMatch(/verif|extract|pull out|sets (exam|the)|we (read|use)/i);
  });

  test("keeps the file-name suggestion hint, announced politely", () => {
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain("We guessed &quot;Past paper or past questions&quot; from the file name.");
    expect(kindHint("notes", null)).toContain("Pick the closest match");
    expect(kindHint("notes", "past_paper")).toContain("You changed this from our guess");
  });
});

describe("upload form", () => {
  const html = renderToStaticMarkup(<UploadForm action={action} notice="Only you can see it." accept="application/pdf" />);

  test("has a required file input with an accessible name, the kind tiles and one primary Upload button", () => {
    const file = inputs(html).find((i) => i.includes('type="file"')) ?? "";
    expect(file).toContain('name="file"');
    expect(file).toContain("required");
    expect(file).toContain("aria-label=");
    expect(html).toContain('class="kind-tile"');
    expect(html).not.toContain("<select");
    expect(html).toContain('class="btn btn-primary btn-block"');
    expect(html).toContain(">Upload<");
    expect(html).toContain("Only you can see it.");
  });

  test("starts on Lecture notes, the default kind", () => {
    const checked = inputs(html).filter((r) => r.includes("checked"));
    expect(checked).toHaveLength(1);
    expect(checked[0]).toContain('value="notes"');
  });
});

describe("paste area", () => {
  const html = renderToStaticMarkup(<UploadForm action={action} notice="n" accept="image/png" />);

  test("is focusable, labelled, shows a visible Paste hint and announces status politely", () => {
    expect(html).toMatch(/<div class="paste-area" tabindex="0" role="group" aria-label="[^"]+" aria-describedby="paste-hint"/);
    expect(html).toContain("<strong>Paste:</strong>");
    expect(html).toContain("Ctrl+V");
    expect(html).toMatch(/<p role="status" aria-live="polite"/);
  });

  test("a hidden field tells the server whether the file came from a paste", () => {
    expect(html).toContain('<input type="hidden" name="pasted" value="0"/>');
  });
});


import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import OfflinePage from "./page";

describe("offline page (P-003)", () => {
  test("says plainly that this needs a connection and points to saved notes", () => {
    const html = renderToStaticMarkup(<OfflinePage />);
    expect(html).toContain('<main id="main"');
    expect(html).toContain("You are offline");
    expect(html).toContain("Saved notes");
    expect(html).toContain("Try again");
  });
});

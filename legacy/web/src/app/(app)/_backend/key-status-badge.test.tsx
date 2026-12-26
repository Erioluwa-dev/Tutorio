import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { KeyStatusBadge, UnverifiedKeyNotice } from "./key-status-badge";

describe("key status badge (E-006)", () => {
  test("text plus symbol for every status; nothing for legacy questions", () => {
    expect(renderToStaticMarkup(<KeyStatusBadge status="verified" />)).toContain("Verified");
    expect(renderToStaticMarkup(<KeyStatusBadge status="proposed" />)).toContain("Proposed");
    expect(renderToStaticMarkup(<KeyStatusBadge status="unkeyed" />)).toContain("No answer yet");
    expect(renderToStaticMarkup(<KeyStatusBadge status="disputed" />)).toContain("Disputed");
    expect(renderToStaticMarkup(<KeyStatusBadge status="disputed" />)).toContain('aria-hidden="true"');
    expect(renderToStaticMarkup(<KeyStatusBadge status={null} />)).toBe("");
  });

  test("the unverified notice shows only for unkeyed and proposed answers", () => {
    expect(renderToStaticMarkup(<UnverifiedKeyNotice status="unkeyed" />)).toContain("This answer hasn&#x27;t been verified yet.");
    expect(renderToStaticMarkup(<UnverifiedKeyNotice status="proposed" />)).toContain("verified yet");
    expect(renderToStaticMarkup(<UnverifiedKeyNotice status="verified" />)).toBe("");
    expect(renderToStaticMarkup(<UnverifiedKeyNotice status={null} />)).toBe("");
  });
});

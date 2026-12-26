import { describe, expect, test } from "bun:test";
import { parseRichText } from "./rich-text-parse";

describe("parseRichText", () => {
  test("separates paragraphs and fenced code", () => {
    expect(parseRichText("Hi\n\n```js\nlet a = 1;\n```\nAfter")).toEqual([
      { kind: "paragraph", text: "Hi" },
      { kind: "code", code: "let a = 1;" },
      { kind: "paragraph", text: "After" },
    ]);
  });
});

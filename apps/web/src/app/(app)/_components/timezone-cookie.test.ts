import { describe, expect, test } from "bun:test";
import { parseTzOffset } from "./timezone-cookie";

describe("parseTzOffset", () => {
  test("accepts real offsets and falls back to UTC otherwise", () => {
    expect(parseTzOffset("60")).toBe(60);
    expect(parseTzOffset("-300")).toBe(-300);
    expect(parseTzOffset(undefined)).toBe(0);
    expect(parseTzOffset("abc")).toBe(0);
    expect(parseTzOffset("100000")).toBe(0);
  });
});

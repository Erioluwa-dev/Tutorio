import { describe, expect, test } from "bun:test";
import { parseEnvContent } from "./rootEnv";

describe("parseEnvContent", () => {
  test("parses basic pairs, skips blanks and comments", () => {
    expect(parseEnvContent("A=1\n\n# comment\nB=two\n")).toEqual({ A: "1", B: "two" });
  });
  test("strips one layer of matching quotes, keeps trailing = in values", () => {
    expect(parseEnvContent('Q="a=b"\nS=\'x\'\nSECRET=abc=\n')).toEqual({ Q: "a=b", S: "x", SECRET: "abc=" });
  });
  test("supports export prefix, ignores malformed lines, last wins", () => {
    expect(parseEnvContent("export E=1\nNOEQUALS\n=novalue\nE=2\n")).toEqual({ E: "2" });
  });
});

import { describe, expect, test } from "bun:test";
import { toSpeakableText } from "./speakable-text";

describe("toSpeakableText", () => {
  test("reads prose", () => {
    expect(toSpeakableText("A loop repeats\nsteps.\n\nIt stops.")).toBe("A loop repeats steps.\nIt stops.");
  });
  test("skips fenced code blocks", () => {
    expect(toSpeakableText("Try this:\n\n```py\nprint(1)\n```\n\nThen run it.")).toBe("Try this:\nThen run it.");
  });
  test("skips inline code and formulas", () => {
    expect(toSpeakableText("Call `foo()` when $x^2 + 1$ is big, or \\(y=2\\) or $$z$$ ok.")).toBe(
      "Call when is big, or or ok.",
    );
  });
  test("drops paragraphs that are only code or formula", () => {
    expect(toSpeakableText("$$a=b$$", "`x`", "Real words")).toBe("Real words");
  });
  test("ignores empty and null input", () => {
    expect(toSpeakableText(null, undefined, "  ")).toBe("");
  });
  test("keeps a lone currency amount", () => {
    expect(toSpeakableText("It costs $5 today.")).toBe("It costs $5 today.");
  });
  test("joins several sources", () => {
    expect(toSpeakableText("One.", "Two.")).toBe("One.\nTwo.");
  });
});

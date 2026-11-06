import { describe, expect, test } from "bun:test";
import { createStringFieldExtractor } from "./json-stream";

const PATH = ["result", "explanation"] as const;

/** Small deterministic PRNG so a failure reproduces. */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

function splitAt(text: string, rand: () => number, maxPiece: number): string[] {
  const pieces: string[] = [];
  let i = 0;
  while (i < text.length) {
    const n = 1 + Math.floor(rand() * maxPiece);
    pieces.push(text.slice(i, i + n));
    i += n;
  }
  return pieces;
}

function run(json: string, pieces: string[]): string {
  const ex = createStringFieldExtractor(PATH);
  let out = "";
  for (const p of pieces) out += ex.push(p);
  expect(pieces.join("")).toBe(json);
  return out;
}

const NASTY = [
  "plain",
  'quote " inside and backslash \\ and slash /',
  "line1\nline2\ttabbed\r\n",
  "braces { } [ ] , : in text",
  '"explanation": "fake"',
  "café 中文 ☃ \u0000 \u001f",
  "emoji \u{1F600}\u{1F9EA} pair",
  "\\u0041 literal backslash-u",
  "ends with backslash \\",
  "x".repeat(300),
];

function reply(explanation: string, order: "result-first" | "result-last" = "result-first"): string {
  const result = { explanation };
  const others = {
    evidence: ["explanation", '{"result":{"explanation":"decoy"}}'],
    confidence: 0.8,
    identified_uncertainties: [],
    recommended_next_action: null,
  };
  return JSON.stringify(order === "result-first" ? { result, ...others } : { ...others, result });
}

describe("createStringFieldExtractor", () => {
  test("extracts the whole field from one chunk", () => {
    const ex = createStringFieldExtractor(PATH);
    expect(ex.push(reply("Hello there."))).toBe("Hello there.");
    expect(ex.complete).toBe(true);
  });

  test("decodes every JSON escape form", () => {
    const text = 'a\\nb\\tc\\"d\\\\e\\/f\\bg\\fh\\ri \\u00e9 \\u4E2D \\ud83d\\ude00';
    const json = `{"result":{"explanation":"${text}"}}`;
    const expected = (JSON.parse(json) as { result: { explanation: string } }).result.explanation;
    expect(createStringFieldExtractor(PATH).push(json)).toBe(expected);
  });

  test("fuzz: any chunking of any reply yields exactly the parsed value", () => {
    const rand = rng(12345);
    for (let round = 0; round < 400; round++) {
      const parts = Array.from({ length: 1 + Math.floor(rand() * 4) }, () => NASTY[Math.floor(rand() * NASTY.length)] as string);
      const explanation = parts.join(" ");
      const json = reply(explanation, rand() < 0.5 ? "result-first" : "result-last");
      const pieces = splitAt(json, rand, 1 + Math.floor(rand() * 12));
      expect(run(json, pieces)).toBe(explanation);
    }
  });

  test("fuzz: one-character chunks, including through every escape and surrogate pair", () => {
    for (const explanation of NASTY) {
      const json = reply(explanation);
      expect(run(json, json.match(/[\s\S]/gu) ?? [])).toBe(explanation);
      // Splitting by UTF-16 unit separates surrogate pairs.
      const units = json.split("");
      expect(run(json, units)).toBe(explanation);
    }
  });

  test("fuzz: cutting at every single position", () => {
    const explanation = 'Say "hi"\n\\ \u{1F600} café';
    const json = reply(explanation);
    for (let cut = 0; cut <= json.length; cut++) {
      expect(run(json, [json.slice(0, cut), json.slice(cut)])).toBe(explanation);
    }
  });

  test("never emits a piece that ends in a lone high surrogate", () => {
    const json = reply("a\u{1F600}b");
    const ex = createStringFieldExtractor(PATH);
    for (const unit of json.split("")) {
      const piece = ex.push(unit);
      if (piece === "") continue;
      const last = piece.charCodeAt(piece.length - 1);
      expect(last >= 0xd800 && last <= 0xdbff).toBe(false);
    }
  });

  test("ignores look-alike fields elsewhere and strings that contain structure", () => {
    const json = JSON.stringify({
      explanation: "top-level decoy",
      evidence: [{ result: { explanation: "array decoy" } }],
      other: { result: { explanation: "other decoy" } },
      result: { note: "}{", explanation: "the real one", explanation2: "not this" },
    });
    expect(run(json, splitAt(json, rng(7), 3))).toBe("the real one");
  });

  test("only the first match is captured", () => {
    const json = '{"result":{"explanation":"first","explanation":"second"}}';
    expect(createStringFieldExtractor(PATH).push(json)).toBe("first");
  });

  test("emits progressively and reports completion only at the closing quote", () => {
    const ex = createStringFieldExtractor(PATH);
    expect(ex.push('{"result":{"expla')).toBe("");
    expect(ex.push('nation":"Hel')).toBe("Hel");
    expect(ex.complete).toBe(false);
    expect(ex.push('lo')).toBe("lo");
    expect(ex.push('","confidence":1')).toBe("");
    expect(ex.complete).toBe(true);
  });

  test("truncated or malformed input yields what was seen and never throws", () => {
    const ex = createStringFieldExtractor(PATH);
    expect(ex.push('{"result":{"explanation":"cut off \\u00')).toBe("cut off ");
    expect(ex.complete).toBe(false);
    expect(createStringFieldExtractor(PATH).push('{"result":{"explanation":"bad \\uZZZZ ok"}}')).toBe("bad � ok");
    expect(createStringFieldExtractor(PATH).push("not json at all }}}]]]")).toBe("");
  });

  test("a lone surrogate escape becomes the replacement character", () => {
    expect(createStringFieldExtractor(PATH).push('{"result":{"explanation":"a\\ud83dz"}}')).toBe("a�z");
  });
});

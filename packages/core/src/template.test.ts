import { describe, expect, test } from "bun:test";
import {
  QuestionTemplateSchema,
  TemplateError,
  TemplateMathError,
  approveTemplate,
  evaluateTemplateExpression,
  formatTemplateValue,
  instantiate,
  parseFormattedAnswer,
  parseTemplateExpression,
  solveTemplate,
  templateValueToNumber,
  type QuestionTemplate,
} from "./template";

const rule = { tolerance_rel: 0, tolerance_abs: 1e-9 } as const;

const fractionsAddition: QuestionTemplate = {
  id: "maths.fraction_addition",
  version: 1,
  kind: "multiple_choice",
  prompt: "Evaluate {a}/{b} + {c}/{d}.",
  params: {
    a: { type: "int", min: 1, max: 9 },
    b: { type: "int", min: 2, max: 9 },
    c: { type: "int", min: 1, max: 9 },
    d: { type: "int", min: 2, max: 9 },
  },
  derived: [],
  answer: { expr: "a/b + c/d", format: "fraction" },
  distractors: [
    { misconception_key: "add_across", expr: "(a+c)/(b+d)" },
    { misconception_key: "add_numerators_multiply_denominators", expr: "(a+c)/(b*d)" },
    { misconception_key: "multiply_instead", expr: "(a*c)/(b*d)" },
    { misconception_key: "subtract_instead", expr: "(a*d - c*b)/(b*d)" },
    { misconception_key: "add_denominators_only", expr: "(a*d + c*b)/(b+d)" },
  ],
  rule,
};

const quadraticByFactoring: QuestionTemplate = {
  id: "maths.quadratic_factoring",
  version: 1,
  kind: "multiple_choice",
  prompt: "Solve x^2 {b:signed}x {c:signed} = 0 and give the larger root.",
  params: {
    r1: { type: "int", min: 1, max: 9 },
    r2: { type: "int", min: 1, max: 9 },
  },
  derived: [
    { name: "b", expr: "-(r1 + r2)" },
    { name: "c", expr: "r1 * r2" },
  ],
  answer: { expr: "max(r1, r2)", format: "integer" },
  distractors: [
    { misconception_key: "sign_error", expr: "-min(r1, r2)" },
    { misconception_key: "sum_of_roots", expr: "r1 + r2" },
    { misconception_key: "product_of_roots", expr: "r1 * r2" },
    { misconception_key: "difference_of_roots", expr: "abs(r1 - r2)" },
  ],
  rule,
};

const brokenDivision: QuestionTemplate = {
  id: "broken.division",
  version: 1,
  kind: "exact_value",
  prompt: "Divide {a} by {b}.",
  params: {
    a: { type: "int", min: 1, max: 9 },
    b: { type: "int", min: 0, max: 3 },
  },
  derived: [],
  answer: { expr: "a / b", format: "decimal", decimals: 2 },
  distractors: [],
  rule,
};

const evalText = (expr: string, format: "integer" | "decimal" | "fraction" = "fraction", vars: Record<string, number> = {}): string =>
  formatTemplateValue(evaluateTemplateExpression(expr, vars), format, 4);

describe("expression parser and evaluator", () => {
  test("multiplication binds tighter than addition", () => {
    expect(evalText("2 + 3 * 4")).toBe("14");
    expect(evalText("2 * 3 + 4")).toBe("10");
    expect(evalText("10 - 4 - 3")).toBe("3");
    expect(evalText("100 / 10 / 5")).toBe("2");
  });

  test("parentheses override precedence", () => {
    expect(evalText("(2 + 3) * 4")).toBe("20");
    expect(evalText("2 * (3 + 4) - (1 + 1)")).toBe("12");
  });

  test("unary minus is looser than ^ so -2^2 is -4", () => {
    expect(evalText("-2^2")).toBe("-4");
    expect(evalText("(-2)^2")).toBe("4");
    expect(evalText("3 - -2")).toBe("5");
    expect(evalText("2 * -3")).toBe("-6");
  });

  test("^ is right-associative and accepts a signed exponent", () => {
    expect(evalText("2^3^2")).toBe("512");
    expect(evalText("2^-2")).toBe("1/4");
  });

  test("rational arithmetic is exact: 1/3 + 1/6 = 1/2", () => {
    expect(evalText("1/3 + 1/6")).toBe("1/2");
    expect(evalText("1/3 * 3")).toBe("1");
    expect(evalText("(2/3)^3")).toBe("8/27");
  });

  test("decimal literals and parameters are read exactly", () => {
    expect(evalText("0.1 + 0.2")).toBe("3/10");
    expect(evalText("a + b", "fraction", { a: 0.1, b: 0.2 })).toBe("3/10");
    expect(evalText("0.1 * 3", "decimal")).toBe("0.3000");
  });

  test("division by zero is an error, not Infinity", () => {
    expect(() => evaluateTemplateExpression("1/0")).toThrow(TemplateMathError);
    expect(() => evaluateTemplateExpression("1/(2-2)")).toThrow(TemplateMathError);
    expect(() => evaluateTemplateExpression("0^-1")).toThrow(TemplateMathError);
    expect(() => evaluateTemplateExpression("x/y", { x: 1, y: 0 })).toThrow(TemplateMathError);
  });

  test("non-finite and domain errors are rejected", () => {
    expect(() => evaluateTemplateExpression("sqrt(-1)")).toThrow(TemplateMathError);
    expect(() => evaluateTemplateExpression("ln(0)")).toThrow(TemplateMathError);
    expect(() => evaluateTemplateExpression("log10(-5)")).toThrow(TemplateMathError);
    expect(() => evaluateTemplateExpression("asin(2)")).toThrow(TemplateMathError);
    expect(() => evaluateTemplateExpression("tan(90)")).toThrow(TemplateMathError);
    expect(() => evaluateTemplateExpression("(-8)^(1/2)")).toThrow(TemplateMathError);
    expect(() => evaluateTemplateExpression("10^10000")).toThrow(TemplateMathError);
  });

  test("sqrt is exact for perfect squares and a float otherwise", () => {
    expect(evalText("sqrt(16)")).toBe("4");
    expect(evalText("sqrt(1/4)")).toBe("1/2");
    expect(templateValueToNumber(evaluateTemplateExpression("sqrt(2)"))).toBeCloseTo(1.41421356, 7);
    expect(evaluateTemplateExpression("sqrt(2)").kind).toBe("float");
  });

  test("fractional powers are exact when the root is exact", () => {
    expect(evalText("8^(1/3)")).toBe("2");
    expect(evalText("(1/4)^(3/2)")).toBe("1/8");
    expect(templateValueToNumber(evaluateTemplateExpression("2^0.5"))).toBeCloseTo(Math.SQRT2, 10);
  });

  test("trig works in degrees and is exact at the standard angles", () => {
    expect(evalText("sin(30)")).toBe("1/2");
    expect(evalText("cos(60)")).toBe("1/2");
    expect(evalText("cos(90)")).toBe("0");
    expect(evalText("sin(210)")).toBe("-1/2");
    expect(evalText("tan(45)")).toBe("1");
    expect(templateValueToNumber(evaluateTemplateExpression("sin(45)"))).toBeCloseTo(Math.SQRT1_2, 10);
  });

  test("inverse trig returns degrees", () => {
    expect(evalText("asin(1/2)")).toBe("30");
    expect(evalText("acos(1/2)")).toBe("60");
    expect(evalText("atan(1)")).toBe("45");
  });

  test("ln and log10", () => {
    expect(evalText("log10(1000)")).toBe("3");
    expect(evalText("ln(1)")).toBe("0");
    expect(templateValueToNumber(evaluateTemplateExpression("ln(10)"))).toBeCloseTo(Math.LN10, 10);
  });

  test("round, floor and ceil", () => {
    expect(evalText("round(2.5)")).toBe("3");
    expect(evalText("round(-2.5)")).toBe("-3");
    expect(evalText("round(2.675, 2)")).toBe("67/25");
    expect(evalText("floor(-1.5)")).toBe("-2");
    expect(evalText("ceil(-1.5)")).toBe("-1");
    expect(evalText("floor(7/2)")).toBe("3");
    expect(evalText("ceil(7/2)")).toBe("4");
  });

  test("min, max, abs, gcd, lcm", () => {
    expect(evalText("min(3, 1/2, 2)")).toBe("1/2");
    expect(evalText("max(3, 1/2, 2)")).toBe("3");
    expect(evalText("abs(-7/3)")).toBe("7/3");
    expect(evalText("gcd(12, 18)")).toBe("6");
    expect(evalText("lcm(4, 6)")).toBe("12");
    expect(() => evaluateTemplateExpression("gcd(1/2, 3)")).toThrow(TemplateMathError);
  });

  test("pi is a constant", () => {
    expect(templateValueToNumber(evaluateTemplateExpression("pi"))).toBeCloseTo(Math.PI, 12);
    expect(templateValueToNumber(evaluateTemplateExpression("2*pi*r", { r: 7 }))).toBeCloseTo(2 * Math.PI * 7, 10);
  });

  test("syntax errors, unknown names and unknown functions are rejected", () => {
    for (const bad of ["", "1 +", "(1", "1)", "2 3", "1 + * 2", "sqrt()", "sqrt(1, 2)", "foo(1)", "2 $ 3", "1;2", "a.b"]) {
      expect(() => evaluateTemplateExpression(bad)).toThrow(TemplateError);
    }
    expect(() => evaluateTemplateExpression("missing + 1")).toThrow(TemplateError);
    expect(() => evaluateTemplateExpression("constructor")).toThrow(TemplateError);
    expect(() => evaluateTemplateExpression("toString + 1")).toThrow(TemplateError);
  });

  test("no host code can be reached through an expression", () => {
    for (const hostile of ["process.exit(1)", "globalThis", "eval('1')", "Function('return 1')()", "(() => 1)()"]) {
      expect(() => evaluateTemplateExpression(hostile)).toThrow(TemplateError);
    }
  });

  test("deep nesting is rejected instead of overflowing the stack", () => {
    const deep = `${"(".repeat(200)}1${")".repeat(200)}`;
    expect(() => parseTemplateExpression(deep)).toThrow(TemplateError);
    expect(() => parseTemplateExpression("1+".repeat(300))).toThrow(TemplateError);
  });
});

describe("answer formatting", () => {
  test("fractions are in lowest terms with the sign on the numerator", () => {
    expect(evalText("6/8")).toBe("3/4");
    expect(evalText("-6/8")).toBe("-3/4");
    expect(evalText("6/-8")).toBe("-3/4");
    expect(evalText("4/2")).toBe("2");
  });

  test("a float is never presented as a fraction", () => {
    expect(() => formatTemplateValue(evaluateTemplateExpression("sqrt(2)"), "fraction")).toThrow(TemplateMathError);
  });

  test("integer format rejects non-integers", () => {
    expect(() => formatTemplateValue(evaluateTemplateExpression("7/2"), "integer")).toThrow(TemplateMathError);
    expect(formatTemplateValue(evaluateTemplateExpression("14/2"), "integer")).toBe("7");
  });

  test("decimals round half away from zero on the exact value", () => {
    expect(formatTemplateValue(evaluateTemplateExpression("2.675"), "decimal", 2)).toBe("2.68");
    expect(formatTemplateValue(evaluateTemplateExpression("-2.5"), "decimal", 0)).toBe("-3");
    expect(formatTemplateValue(evaluateTemplateExpression("-0.001"), "decimal", 2)).toBe("0.00");
    expect(formatTemplateValue(evaluateTemplateExpression("1/3"), "decimal", 3)).toBe("0.333");
    expect(formatTemplateValue(evaluateTemplateExpression("5"), "decimal")).toBe("5.00");
  });

  test("formatted answers parse back", () => {
    expect(parseFormattedAnswer("3/4", "fraction")).not.toBeNull();
    expect(parseFormattedAnswer("6/8", "fraction")).toBeNull();
    expect(parseFormattedAnswer("-12", "integer")).not.toBeNull();
    expect(parseFormattedAnswer("1.5", "integer")).toBeNull();
    expect(parseFormattedAnswer("0.30", "decimal")).not.toBeNull();
    expect(parseFormattedAnswer("1/0", "fraction")).toBeNull();
    expect(parseFormattedAnswer("abc", "decimal")).toBeNull();
  });
});

describe("QuestionTemplateSchema", () => {
  test("accepts the sample templates", () => {
    for (const t of [fractionsAddition, quadraticByFactoring, brokenDivision]) {
      expect(QuestionTemplateSchema.safeParse(t).success).toBe(true);
    }
  });

  test("rejects an expression that does not parse", () => {
    const bad = { ...fractionsAddition, answer: { expr: "a +", format: "fraction" } };
    expect(QuestionTemplateSchema.safeParse(bad).success).toBe(false);
  });

  test("rejects reserved, invalid and duplicate names", () => {
    const base = { ...fractionsAddition, derived: [] };
    expect(QuestionTemplateSchema.safeParse({ ...base, params: { sqrt: { type: "int", min: 1, max: 2 } } }).success).toBe(false);
    expect(QuestionTemplateSchema.safeParse({ ...base, params: { "a b": { type: "int", min: 1, max: 2 } } }).success).toBe(false);
    expect(
      QuestionTemplateSchema.safeParse({ ...base, derived: [{ name: "a", expr: "1" }] }).success,
    ).toBe(false);
  });

  test("rejects an unknown kind or format", () => {
    expect(QuestionTemplateSchema.safeParse({ ...fractionsAddition, kind: "essay" }).success).toBe(false);
    expect(QuestionTemplateSchema.safeParse({ ...fractionsAddition, answer: { expr: "1", format: "roman" } }).success).toBe(false);
  });
});

describe("instantiate", () => {
  test("the same seed gives the same question", () => {
    for (const t of [fractionsAddition, quadraticByFactoring]) {
      for (const seed of [0, 1, 7, 12345]) {
        expect(instantiate(t, seed)).toEqual(instantiate(t, seed));
      }
    }
  });

  test("different seeds vary the question", () => {
    const prompts = new Set(Array.from({ length: 30 }, (_, seed) => instantiate(fractionsAddition, seed).prompt));
    expect(prompts.size).toBeGreaterThan(15);
  });

  test("never touches Math.random", () => {
    const original = Math.random;
    Math.random = () => {
      throw new Error("Math.random was called");
    };
    try {
      expect(() => instantiate(fractionsAddition, 3)).not.toThrow();
      expect(() => approveTemplate(quadraticByFactoring, { seeds: 20 })).not.toThrow();
    } finally {
      Math.random = original;
    }
  });

  test("fills placeholders and renders signed terms", () => {
    const q = instantiate(quadraticByFactoring, 4);
    expect(q.prompt).toMatch(/^Solve x\^2 - \d+x \+ \d+ = 0 and give the larger root\.$/);
    expect(q.prompt).not.toContain("{");
    expect(instantiate(fractionsAddition, 4).prompt).toMatch(/^Evaluate \d\/\d \+ \d\/\d\.$/);
  });

  test("the printed polynomial really has the keyed roots", () => {
    for (let seed = 0; seed < 50; seed += 1) {
      const q = instantiate(quadraticByFactoring, seed);
      const m = /x\^2 - (\d+)x \+ (\d+) = 0/.exec(q.prompt);
      const sum = Number(m?.[1]);
      const product = Number(m?.[2]);
      const root = Number(q.answer);
      const other = sum - root;
      expect(other * root).toBe(product);
      expect(root).toBeGreaterThanOrEqual(other);
    }
  });

  test("multiple choice gives a-d options holding the answer and 3 distinct distractors", () => {
    for (let seed = 0; seed < 100; seed += 1) {
      const q = instantiate(quadraticByFactoring, seed);
      expect(q.options.map((o) => o.id)).toEqual(["a", "b", "c", "d"]);
      expect(new Set(q.options.map((o) => o.text)).size).toBe(4);
      expect(q.options.find((o) => o.id === q.correctOptionId)?.text).toBe(q.answer);
    }
  });

  test("the correct option moves around between seeds", () => {
    const positions = new Set(Array.from({ length: 60 }, (_, seed) => instantiate(quadraticByFactoring, seed).correctOptionId));
    expect(positions.size).toBe(4);
  });

  test("distractor options carry their misconception key; the answer does not", () => {
    const q = instantiate(quadraticByFactoring, 9);
    const keyed = q.options.filter((o) => o.misconception_key !== undefined);
    expect(keyed).toHaveLength(3);
    const correct = q.options.find((o) => o.id === q.correctOptionId);
    expect(correct?.misconception_key).toBeUndefined();
  });

  test("a distractor equal to the answer is dropped, not offered as a second correct option", () => {
    const t: QuestionTemplate = {
      ...quadraticByFactoring,
      params: { r1: { type: "int", min: 3, max: 3 }, r2: { type: "int", min: 5, max: 5 } },
      distractors: [
        { misconception_key: "same", expr: "max(r1, r2)" },
        { misconception_key: "a", expr: "r1" },
        { misconception_key: "a_again", expr: "r1" },
        { misconception_key: "b", expr: "r1 + r2" },
        { misconception_key: "c", expr: "r1 * r2" },
        { misconception_key: "d", expr: "r2 + 1" },
      ],
    };
    const q = instantiate(t, 1);
    expect(q.options).toHaveLength(4);
    expect(q.options.filter((o) => o.text === "5")).toHaveLength(1);
    expect(q.options.map((o) => o.misconception_key)).not.toContain("same");
    expect(q.options.map((o) => o.misconception_key)).not.toContain("a_again");
  });

  test("a distractor that divides by zero is skipped instead of failing the question", () => {
    const t: QuestionTemplate = {
      ...quadraticByFactoring,
      distractors: [{ misconception_key: "zero", expr: "1/(r1 - r1)" }, ...quadraticByFactoring.distractors],
    };
    expect(instantiate(t, 2).options).toHaveLength(4);
  });

  test("exact_value questions have no options", () => {
    const t: QuestionTemplate = { ...quadraticByFactoring, kind: "exact_value" };
    const q = instantiate(t, 1);
    expect(q.options).toEqual([]);
    expect(q.correctOptionId).toBeNull();
  });

  test("a unit is shown in option text but kept out of the answer key", () => {
    const t: QuestionTemplate = { ...quadraticByFactoring, answer: { ...quadraticByFactoring.answer, unit: "m/s" } };
    const q = instantiate(t, 5);
    expect(q.unit).toBe("m/s");
    expect(q.answer).not.toContain("m/s");
    expect(q.options.every((o) => o.text.endsWith(" m/s"))).toBe(true);
  });

  test("an evaluation error surfaces as an error, never as a bogus answer", () => {
    const failing = Array.from({ length: 40 }, (_, seed) => seed).filter((seed) => {
      try {
        instantiate(brokenDivision, seed);
        return false;
      } catch (error) {
        return error instanceof TemplateMathError;
      }
    });
    expect(failing.length).toBeGreaterThan(0);
  });

  test("nonzero parameters are never zero", () => {
    const t: QuestionTemplate = {
      ...brokenDivision,
      params: { a: { type: "int", min: 1, max: 9 }, b: { type: "int", min: -1, max: 1, nonzero: true } },
    };
    for (let seed = 0; seed < 100; seed += 1) expect(instantiate(t, seed).answer).not.toBe("");
  });

  test("decimal parameters keep their decimal places exactly", () => {
    const t: QuestionTemplate = {
      ...brokenDivision,
      prompt: "A current of {a} A.",
      params: { a: { type: "decimal", min: 0.5, max: 2.5, decimals: 1 }, b: { type: "int", min: 1, max: 1 } },
    };
    for (let seed = 0; seed < 50; seed += 1) {
      const q = instantiate(t, seed);
      expect(q.prompt).toMatch(/^A current of (0\.[5-9]|1(\.\d)?|2(\.[0-5])?) A\.$/);
    }
  });
});

describe("solveTemplate", () => {
  test("computes the key for explicit values", () => {
    expect(solveTemplate(fractionsAddition, { a: 1, b: 3, c: 1, d: 6 }).answer).toBe("1/2");
    expect(solveTemplate(quadraticByFactoring, { r1: 2, r2: 3 }).answer).toBe("3");
  });

  test("a missing value is an error", () => {
    expect(() => solveTemplate(fractionsAddition, { a: 1 })).toThrow(TemplateError);
  });
});

describe("approveTemplate", () => {
  test("a fractions-addition template passes", () => {
    expect(approveTemplate(fractionsAddition)).toEqual({ ok: true, problems: [] });
  });

  test("a quadratic-by-factoring template passes", () => {
    expect(approveTemplate(quadraticByFactoring)).toEqual({ ok: true, problems: [] });
  });

  test("a template that divides by zero on some seeds fails", () => {
    const result = approveTemplate(brokenDivision);
    expect(result.ok).toBe(false);
    expect(result.problems.join("\n")).toContain("division by zero");
  });

  test("a schema-invalid template fails with the schema problems", () => {
    const result = approveTemplate({ id: "x" });
    expect(result.ok).toBe(false);
    expect(result.problems.length).toBeGreaterThan(0);
    expect(result.problems.every((p) => p.startsWith("schema:"))).toBe(true);
  });

  test("an unbound placeholder fails", () => {
    const result = approveTemplate({ ...fractionsAddition, prompt: "Evaluate {a}/{zzz}." });
    expect(result.ok).toBe(false);
    expect(result.problems.join("\n")).toContain("{zzz}");
  });

  test("a reference to an undefined or later name fails", () => {
    const later = approveTemplate({
      ...quadraticByFactoring,
      derived: [
        { name: "b", expr: "c + 1" },
        { name: "c", expr: "r1" },
      ],
    });
    expect(later.ok).toBe(false);
    expect(later.problems.join("\n")).toContain('"c"');
  });

  test("an inverted parameter range fails", () => {
    const result = approveTemplate({ ...fractionsAddition, params: { ...fractionsAddition.params, a: { type: "int", min: 9, max: 1 } } });
    expect(result.ok).toBe(false);
    expect(result.problems.join("\n")).toContain("min 9 greater than max 1");
  });

  test("a non-whole answer under integer format fails", () => {
    const result = approveTemplate({ ...quadraticByFactoring, answer: { expr: "r1 / 2", format: "integer" } });
    expect(result.ok).toBe(false);
    expect(result.problems.join("\n")).toContain("not a whole number");
  });

  test("too few distinct distractors fails", () => {
    const result = approveTemplate({ ...quadraticByFactoring, distractors: quadraticByFactoring.distractors.slice(0, 2) });
    expect(result.ok).toBe(false);
    expect(result.problems.join("\n")).toContain("fewer than 3 distinct distractors");
  });

  test("distractors that all equal the answer fail", () => {
    const result = approveTemplate({
      ...quadraticByFactoring,
      distractors: [
        { misconception_key: "p", expr: "max(r1, r2)" },
        { misconception_key: "q", expr: "max(r2, r1)" },
        { misconception_key: "r", expr: "max(r1, r2) + 0" },
      ],
    });
    expect(result.ok).toBe(false);
  });

  test("a distractor that errors often is reported", () => {
    const result = approveTemplate({
      ...quadraticByFactoring,
      distractors: [{ misconception_key: "zero", expr: "1/(r1 - r1)" }, ...quadraticByFactoring.distractors],
    });
    expect(result.ok).toBe(false);
    expect(result.problems.join("\n")).toContain('distractor "zero" failed');
  });

  test("exact_value templates do not need distractors", () => {
    expect(approveTemplate({ ...quadraticByFactoring, kind: "exact_value", distractors: [] }).ok).toBe(true);
  });

  test("the seed count is configurable", () => {
    expect(approveTemplate(brokenDivision, { seeds: 1 }).problems.join("\n")).not.toContain("of 200");
  });
});

import { z } from "zod";

/**
 * Declarative question templates for maths and science. The answer key comes from evaluating the template's
 * expressions in code, never from a model: a template is approved once by a human, then every instance is
 * computed. Expressions run on a small hand-written parser and an exact-rational evaluator (no eval, no Function).
 */

/** A problem in a template or expression: bad syntax, an unknown name, or a template that cannot be evaluated. */
export class TemplateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TemplateError";
  }
}

/**
 * A mathematical failure for particular inputs (division by zero, a non-finite result, an answer that does not fit
 * its format). Wrong-method distractors may legitimately hit these, so only this subclass is tolerated there.
 */
export class TemplateMathError extends TemplateError {
  constructor(message: string) {
    super(message);
    this.name = "TemplateMathError";
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Values and exact arithmetic
// ---------------------------------------------------------------------------------------------------------------

interface ExactValue {
  readonly kind: "exact";
  /** Always in lowest terms with a positive denominator. */
  readonly n: bigint;
  readonly d: bigint;
}
interface FloatValue {
  readonly kind: "float";
  readonly value: number;
}
/** Exact rational while only + - * / and integer powers are used; a float after sqrt, trig, ln or fractional powers. */
export type TemplateValue = ExactValue | FloatValue;

function absBig(a: bigint): bigint {
  return a < 0n ? -a : a;
}

function gcdBig(a: bigint, b: bigint): bigint {
  let x = absBig(a);
  let y = absBig(b);
  while (y !== 0n) {
    [x, y] = [y, x % y];
  }
  return x;
}

function exact(n: bigint, d = 1n): ExactValue {
  if (d === 0n) throw new TemplateMathError("division by zero");
  const g = gcdBig(n, d);
  const sign = d < 0n ? -1n : 1n;
  return { kind: "exact", n: (n / g) * sign, d: (d / g) * sign };
}

function exactToNumber(v: ExactValue): number {
  const r = Number(v.n) / Number(v.d);
  if (!Number.isFinite(r)) throw new TemplateMathError("number is too large");
  return r;
}

function toFloat(v: TemplateValue): number {
  return v.kind === "exact" ? exactToNumber(v) : v.value;
}

/** Trig and root results carry binary noise (sin 30 = 0.49999999999999994); 14 digits removes it without hiding real error. */
function fromFloat(x: number): TemplateValue {
  if (!Number.isFinite(x)) throw new TemplateMathError("result is not a finite number");
  const cleaned = Number(x.toPrecision(14));
  if (Number.isSafeInteger(cleaned)) return exact(BigInt(cleaned));
  return { kind: "float", value: cleaned };
}

function parseDecimal(text: string): ExactValue {
  const m = /^(-?)(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(text);
  if (!m) throw new TemplateError(`cannot read "${text}" as a number`);
  const [, sign = "", whole = "", frac = "", exp = "0"] = m;
  const shift = Number(exp) - frac.length;
  const digits = BigInt(`${sign}${whole}${frac}`);
  return shift >= 0 ? exact(digits * 10n ** BigInt(shift)) : exact(digits, 10n ** BigInt(-shift));
}

function toExact(v: TemplateValue): ExactValue {
  return v.kind === "exact" ? v : parseDecimal(String(v.value));
}

function floorDiv(n: bigint, d: bigint): bigint {
  const q = n / d;
  return n % d !== 0n && n < 0n ? q - 1n : q;
}

function roundHalfAway(n: bigint, d: bigint): bigint {
  const q = (2n * absBig(n) + d) / (2n * d);
  return n < 0n ? -q : q;
}

function compare(a: TemplateValue, b: TemplateValue): number {
  if (a.kind === "exact" && b.kind === "exact") {
    const left = a.n * b.d;
    const right = b.n * a.d;
    return left < right ? -1 : left > right ? 1 : 0;
  }
  const x = toFloat(a);
  const y = toFloat(b);
  return x < y ? -1 : x > y ? 1 : 0;
}

function negate(v: TemplateValue): TemplateValue {
  return v.kind === "exact" ? exact(-v.n, v.d) : fromFloat(-v.value);
}

function arith(op: "+" | "-" | "*" | "/", a: TemplateValue, b: TemplateValue): TemplateValue {
  if (a.kind === "exact" && b.kind === "exact") {
    switch (op) {
      case "+":
        return exact(a.n * b.d + b.n * a.d, a.d * b.d);
      case "-":
        return exact(a.n * b.d - b.n * a.d, a.d * b.d);
      case "*":
        return exact(a.n * b.n, a.d * b.d);
      case "/":
        if (b.n === 0n) throw new TemplateMathError("division by zero");
        return exact(a.n * b.d, a.d * b.n);
    }
  }
  const x = toFloat(a);
  const y = toFloat(b);
  switch (op) {
    case "+":
      return fromFloat(x + y);
    case "-":
      return fromFloat(x - y);
    case "*":
      return fromFloat(x * y);
    case "/":
      if (y === 0) throw new TemplateMathError("division by zero");
      return fromFloat(x / y);
  }
}

/** Integer k-th root of a non-negative integer, or null when it is not a perfect power. */
function intRoot(n: bigint, k: number): bigint | null {
  if (n < 2n) return n;
  const exponent = BigInt(k);
  let lo = 1n;
  let hi = 1n << (BigInt(n.toString(2).length) / exponent + 1n);
  while (lo < hi) {
    const mid = (lo + hi + 1n) / 2n;
    if (mid ** exponent <= n) lo = mid;
    else hi = mid - 1n;
  }
  return lo ** exponent === n ? lo : null;
}

const MAX_EXPONENT = 400n;
const MAX_ROOT_INDEX = 12n;

function power(a: TemplateValue, b: TemplateValue): TemplateValue {
  if (b.kind === "exact" && b.d === 1n) {
    if (absBig(b.n) > MAX_EXPONENT) throw new TemplateMathError("exponent is too large");
    if (a.kind === "exact") {
      if (b.n >= 0n) return exact(a.n ** b.n, a.d ** b.n);
      if (a.n === 0n) throw new TemplateMathError("division by zero");
      return exact(a.d ** -b.n, a.n ** -b.n);
    }
    if (a.value === 0 && b.n < 0n) throw new TemplateMathError("division by zero");
    return fromFloat(a.value ** Number(b.n));
  }
  if (a.kind === "exact" && b.kind === "exact" && a.n >= 0n && b.d <= MAX_ROOT_INDEX && absBig(b.n) <= MAX_EXPONENT) {
    const rootN = intRoot(a.n, Number(b.d));
    const rootD = intRoot(a.d, Number(b.d));
    if (rootN !== null && rootD !== null) return power(exact(rootN, rootD), exact(b.n));
  }
  const base = toFloat(a);
  const exponent = toFloat(b);
  if (base < 0) throw new TemplateMathError("negative base with a non-integer exponent");
  if (base === 0 && exponent < 0) throw new TemplateMathError("division by zero");
  return fromFloat(base ** exponent);
}

// ---------------------------------------------------------------------------------------------------------------
// Functions
// ---------------------------------------------------------------------------------------------------------------

interface FunctionSpec {
  readonly min: number;
  readonly max: number;
  readonly run: (args: readonly TemplateValue[]) => TemplateValue;
}

function arg(args: readonly TemplateValue[], index: number): TemplateValue {
  const v = args[index];
  if (v === undefined) throw new TemplateError("missing function argument");
  return v;
}

function smallInt(v: TemplateValue, lo: number, hi: number, what: string): number {
  const e = toExact(v);
  const n = Number(e.n);
  if (e.d !== 1n || n < lo || n > hi) throw new TemplateMathError(`${what} must be a whole number from ${String(lo)} to ${String(hi)}`);
  return n;
}

function wholeNumber(v: TemplateValue, what: string): bigint {
  const e = toExact(v);
  if (e.d !== 1n) throw new TemplateMathError(`${what} needs whole numbers`);
  return e.n;
}

const toRadians = (degrees: number): number => (degrees * Math.PI) / 180;
const toDegrees = (radians: number): number => (radians * 180) / Math.PI;

const SIN_EXACT = new Map<number, ExactValue>([
  [0, exact(0n)],
  [30, exact(1n, 2n)],
  [90, exact(1n)],
  [150, exact(1n, 2n)],
  [180, exact(0n)],
  [210, exact(-1n, 2n)],
  [270, exact(-1n)],
  [330, exact(-1n, 2n)],
]);

const TAN_EXACT = new Map<number, ExactValue>([
  [0, exact(0n)],
  [45, exact(1n)],
  [135, exact(-1n)],
  [180, exact(0n)],
  [225, exact(1n)],
  [315, exact(-1n)],
]);

function degreesMod360(v: TemplateValue): number | null {
  if (v.kind !== "exact" || v.d !== 1n) return null;
  return Number(((v.n % 360n) + 360n) % 360n);
}

function sinDegrees(v: TemplateValue, shift: bigint): TemplateValue {
  const shifted = v.kind === "exact" && v.d === 1n ? exact(v.n + shift) : v;
  const m = degreesMod360(shifted);
  const known = m === null ? undefined : SIN_EXACT.get(m);
  if (known !== undefined) return known;
  return fromFloat(Math.sin(toRadians(toFloat(shifted))));
}

function tanDegrees(v: TemplateValue): TemplateValue {
  const m = degreesMod360(v);
  if (m !== null && (m === 90 || m === 270)) throw new TemplateMathError("tan is undefined at this angle");
  const known = m === null ? undefined : TAN_EXACT.get(m);
  if (known !== undefined) return known;
  const rad = toRadians(toFloat(v));
  if (Math.abs(Math.cos(rad)) < 1e-12) throw new TemplateMathError("tan is undefined at this angle");
  return fromFloat(Math.tan(rad));
}

function inverseTrig(name: "asin" | "acos", v: TemplateValue): TemplateValue {
  const x = toFloat(v);
  if (x < -1 || x > 1) throw new TemplateMathError(`${name} needs a value from -1 to 1`);
  return fromFloat(toDegrees(name === "asin" ? Math.asin(x) : Math.acos(x)));
}

function positiveLog(name: string, v: TemplateValue, log: (x: number) => number): TemplateValue {
  const x = toFloat(v);
  if (x <= 0) throw new TemplateMathError(`${name} needs a positive value`);
  return fromFloat(log(x));
}

function pow10(k: number): ExactValue {
  return k >= 0 ? exact(10n ** BigInt(k)) : exact(1n, 10n ** BigInt(-k));
}

function extreme(args: readonly TemplateValue[], sign: 1 | -1): TemplateValue {
  let best = arg(args, 0);
  for (const candidate of args.slice(1)) {
    if (compare(candidate, best) * sign > 0) best = candidate;
  }
  return best;
}

const FUNCTIONS = new Map<string, FunctionSpec>([
  [
    "sqrt",
    {
      min: 1,
      max: 1,
      run: (args) => {
        const v = arg(args, 0);
        if (compare(v, exact(0n)) < 0) throw new TemplateMathError("sqrt of a negative number");
        if (v.kind === "exact") {
          const rootN = intRoot(v.n, 2);
          const rootD = intRoot(v.d, 2);
          if (rootN !== null && rootD !== null) return exact(rootN, rootD);
        }
        return fromFloat(Math.sqrt(toFloat(v)));
      },
    },
  ],
  [
    "abs",
    {
      min: 1,
      max: 1,
      run: (args) => {
        const v = arg(args, 0);
        return compare(v, exact(0n)) < 0 ? negate(v) : v;
      },
    },
  ],
  ["min", { min: 1, max: 8, run: (args) => extreme(args, -1) }],
  ["max", { min: 1, max: 8, run: (args) => extreme(args, 1) }],
  [
    "round",
    {
      min: 1,
      max: 2,
      run: (args) => {
        const places = args.length > 1 ? smallInt(arg(args, 1), -12, 12, "round places") : 0;
        const scale = pow10(places);
        const scaled = toExact(arith("*", arg(args, 0), scale));
        return arith("/", exact(roundHalfAway(scaled.n, scaled.d)), scale);
      },
    },
  ],
  [
    "floor",
    {
      min: 1,
      max: 1,
      run: (args) => {
        const e = toExact(arg(args, 0));
        return exact(floorDiv(e.n, e.d));
      },
    },
  ],
  [
    "ceil",
    {
      min: 1,
      max: 1,
      run: (args) => {
        const e = toExact(arg(args, 0));
        return exact(-floorDiv(-e.n, e.d));
      },
    },
  ],
  ["ln", { min: 1, max: 1, run: (args) => positiveLog("ln", arg(args, 0), Math.log) }],
  ["log10", { min: 1, max: 1, run: (args) => positiveLog("log10", arg(args, 0), Math.log10) }],
  ["sin", { min: 1, max: 1, run: (args) => sinDegrees(arg(args, 0), 0n) }],
  ["cos", { min: 1, max: 1, run: (args) => sinDegrees(arg(args, 0), 90n) }],
  ["tan", { min: 1, max: 1, run: (args) => tanDegrees(arg(args, 0)) }],
  ["asin", { min: 1, max: 1, run: (args) => inverseTrig("asin", arg(args, 0)) }],
  ["acos", { min: 1, max: 1, run: (args) => inverseTrig("acos", arg(args, 0)) }],
  ["atan", { min: 1, max: 1, run: (args) => fromFloat(toDegrees(Math.atan(toFloat(arg(args, 0))))) }],
  [
    "gcd",
    {
      min: 2,
      max: 2,
      run: (args) => exact(gcdBig(wholeNumber(arg(args, 0), "gcd"), wholeNumber(arg(args, 1), "gcd"))),
    },
  ],
  [
    "lcm",
    {
      min: 2,
      max: 2,
      run: (args) => {
        const a = wholeNumber(arg(args, 0), "lcm");
        const b = wholeNumber(arg(args, 1), "lcm");
        if (a === 0n || b === 0n) return exact(0n);
        return exact(absBig(a * b) / gcdBig(a, b));
      },
    },
  ],
]);

const CONSTANTS = new Map<string, TemplateValue>([["pi", { kind: "float", value: Math.PI }]]);

// ---------------------------------------------------------------------------------------------------------------
// Parser
// ---------------------------------------------------------------------------------------------------------------

export type ExprNode =
  | { readonly kind: "num"; readonly value: ExactValue }
  | { readonly kind: "name"; readonly name: string }
  | { readonly kind: "neg"; readonly arg: ExprNode }
  | { readonly kind: "bin"; readonly op: "+" | "-" | "*" | "/" | "^"; readonly left: ExprNode; readonly right: ExprNode }
  | { readonly kind: "call"; readonly name: string; readonly args: readonly ExprNode[] };

interface Token {
  readonly type: "num" | "name" | "op" | "end";
  readonly text: string;
}

const END_TOKEN: Token = { type: "end", text: "" };
const MAX_EXPRESSION_LENGTH = 400;
const MAX_NESTING = 64;

function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  const re = /\s*(?:(\d+(?:\.\d+)?|\.\d+)|([A-Za-z_][A-Za-z0-9_]*)|([-+*/^(),]))/y;
  let pos = 0;
  while (pos < source.length) {
    re.lastIndex = pos;
    const m = re.exec(source);
    if (m === null) {
      if (source.slice(pos).trim() === "") break;
      throw new TemplateError(`unexpected character "${source.slice(pos).trim().charAt(0)}" in "${source}"`);
    }
    const [, num, name, op] = m;
    if (num !== undefined) tokens.push({ type: "num", text: num });
    else if (name !== undefined) tokens.push({ type: "name", text: name });
    else if (op !== undefined) tokens.push({ type: "op", text: op });
    pos = re.lastIndex;
  }
  return tokens;
}

/**
 * Grammar, loosest to tightest: sum (+ -), product (* /), unary (- +), power (^, right-associative, whose exponent
 * may itself be signed). So -2^2 is -4 and 2^3^2 is 2^9.
 */
export function parseTemplateExpression(source: string): ExprNode {
  if (source.length > MAX_EXPRESSION_LENGTH) throw new TemplateError("expression is too long");
  const tokens = tokenize(source);
  let pos = 0;
  let depth = 0;

  const peek = (): Token => tokens[pos] ?? END_TOKEN;
  const take = (): Token => {
    const t = peek();
    pos += 1;
    return t;
  };
  const isOp = (text: string): boolean => {
    const t = peek();
    return t.type === "op" && t.text === text;
  };
  const expectOp = (text: string): void => {
    if (!isOp(text)) throw new TemplateError(`expected "${text}" in "${source}"`);
    pos += 1;
  };
  const enter = (): void => {
    depth += 1;
    if (depth > MAX_NESTING) throw new TemplateError("expression is nested too deeply");
  };

  function parseSum(): ExprNode {
    let left = parseProduct();
    while (isOp("+") || isOp("-")) {
      const op = take().text === "+" ? "+" : "-";
      left = { kind: "bin", op, left, right: parseProduct() };
    }
    return left;
  }

  function parseProduct(): ExprNode {
    let left = parseUnary();
    while (isOp("*") || isOp("/")) {
      const op = take().text === "*" ? "*" : "/";
      left = { kind: "bin", op, left, right: parseUnary() };
    }
    return left;
  }

  function parseUnary(): ExprNode {
    if (isOp("-")) {
      pos += 1;
      enter();
      const operand = parseUnary();
      depth -= 1;
      return { kind: "neg", arg: operand };
    }
    if (isOp("+")) {
      pos += 1;
      enter();
      const operand = parseUnary();
      depth -= 1;
      return operand;
    }
    return parsePower();
  }

  function parsePower(): ExprNode {
    const base = parsePrimary();
    if (!isOp("^")) return base;
    pos += 1;
    enter();
    const exponent = parseUnary();
    depth -= 1;
    return { kind: "bin", op: "^", left: base, right: exponent };
  }

  function parsePrimary(): ExprNode {
    const t = take();
    if (t.type === "num") return { kind: "num", value: parseDecimal(t.text) };
    if (t.type === "name") {
      if (!isOp("(")) return { kind: "name", name: t.text };
      pos += 1;
      enter();
      const args: ExprNode[] = [];
      if (!isOp(")")) {
        args.push(parseSum());
        while (isOp(",")) {
          pos += 1;
          args.push(parseSum());
        }
      }
      expectOp(")");
      depth -= 1;
      const spec = FUNCTIONS.get(t.text);
      if (spec === undefined) throw new TemplateError(`unknown function "${t.text}"`);
      if (args.length < spec.min || args.length > spec.max) {
        throw new TemplateError(`${t.text} takes ${String(spec.min)} to ${String(spec.max)} arguments, got ${String(args.length)}`);
      }
      return { kind: "call", name: t.text, args };
    }
    if (t.type === "op" && t.text === "(") {
      enter();
      const inner = parseSum();
      expectOp(")");
      depth -= 1;
      return inner;
    }
    throw new TemplateError(t.type === "end" ? `unexpected end of "${source}"` : `unexpected "${t.text}" in "${source}"`);
  }

  const tree = parseSum();
  if (peek().type !== "end") throw new TemplateError(`unexpected "${peek().text}" in "${source}"`);
  return tree;
}

function collectNames(node: ExprNode, into: Set<string>): Set<string> {
  switch (node.kind) {
    case "num":
      break;
    case "name":
      into.add(node.name);
      break;
    case "neg":
      collectNames(node.arg, into);
      break;
    case "bin":
      collectNames(node.left, into);
      collectNames(node.right, into);
      break;
    case "call":
      for (const a of node.args) collectNames(a, into);
      break;
  }
  return into;
}

function evaluateNode(node: ExprNode, scope: ReadonlyMap<string, TemplateValue>): TemplateValue {
  switch (node.kind) {
    case "num":
      return node.value;
    case "name": {
      const v = scope.get(node.name) ?? CONSTANTS.get(node.name);
      if (v === undefined) throw new TemplateError(`unknown name "${node.name}"`);
      return v;
    }
    case "neg":
      return negate(evaluateNode(node.arg, scope));
    case "bin": {
      const left = evaluateNode(node.left, scope);
      const right = evaluateNode(node.right, scope);
      return node.op === "^" ? power(left, right) : arith(node.op, left, right);
    }
    case "call": {
      const spec = FUNCTIONS.get(node.name);
      if (spec === undefined) throw new TemplateError(`unknown function "${node.name}"`);
      return spec.run(node.args.map((a) => evaluateNode(a, scope)));
    }
  }
}

/** Evaluates one expression; `vars` are plain numbers (decimals are read exactly, so 0.1 stays 1/10). */
export function evaluateTemplateExpression(source: string, vars: Readonly<Record<string, number>> = {}): TemplateValue {
  const scope = new Map<string, TemplateValue>();
  for (const [name, value] of Object.entries(vars)) scope.set(name, numberToValue(value));
  return evaluateNode(parseTemplateExpression(source), scope);
}

function numberToValue(x: number): TemplateValue {
  if (!Number.isFinite(x)) throw new TemplateMathError("parameter is not a finite number");
  return parseDecimal(String(x));
}

export function templateValueToNumber(v: TemplateValue): number {
  return toFloat(v);
}

// ---------------------------------------------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------------------------------------------

export type AnswerFormat = "integer" | "decimal" | "fraction";

const DEFAULT_DECIMALS = 2;

function formatFixed(e: ExactValue, places: number): string {
  const rounded = roundHalfAway(e.n * 10n ** BigInt(places), e.d);
  const digits = absBig(rounded).toString().padStart(places + 1, "0");
  const body = places === 0 ? digits : `${digits.slice(0, -places)}.${digits.slice(-places)}`;
  return rounded < 0n ? `-${body}` : body;
}

/** Formats per the answer format: decimals are rounded half away from zero, fractions are in lowest terms. */
export function formatTemplateValue(v: TemplateValue, format: AnswerFormat, decimals?: number): string {
  switch (format) {
    case "integer": {
      const e = toExact(v);
      if (e.d !== 1n) throw new TemplateMathError("answer is not a whole number");
      return e.n.toString();
    }
    case "decimal":
      return formatFixed(toExact(v), decimals ?? DEFAULT_DECIMALS);
    case "fraction": {
      if (v.kind !== "exact") throw new TemplateMathError("answer is not an exact fraction");
      return v.d === 1n ? v.n.toString() : `${v.n.toString()}/${v.d.toString()}`;
    }
  }
}

function terminatingPlaces(d: bigint): number | null {
  let rest = d;
  let twos = 0;
  let fives = 0;
  while (rest % 2n === 0n) {
    rest /= 2n;
    twos += 1;
  }
  while (rest % 5n === 0n) {
    rest /= 5n;
    fives += 1;
  }
  return rest === 1n ? Math.max(twos, fives) : null;
}

/** How a value reads inside a prompt: no trailing zeros, and a repeating decimal is cut to 4 places. */
function displayValue(v: TemplateValue): string {
  const e = toExact(v.kind === "float" ? { kind: "float", value: Number(v.value.toPrecision(6)) } : v);
  const places = terminatingPlaces(e.d);
  const text = formatFixed(e, places !== null && places <= 12 ? places : 4);
  return text.includes(".") ? text.replace(/\.?0+$/, "") : text;
}

/** Reads a formatted answer back; null when the text is not a valid rendering of the format. */
export function parseFormattedAnswer(text: string, format: AnswerFormat): TemplateValue | null {
  if (format === "integer") return /^-?\d+$/.test(text) ? parseDecimal(text) : null;
  if (format === "decimal") return /^-?\d+(?:\.\d+)?$/.test(text) ? parseDecimal(text) : null;
  const m = /^(-?\d+)(?:\/(\d+))?$/.exec(text);
  if (m === null) return null;
  const [, numerator = "", denominator] = m;
  if (denominator === undefined) return parseDecimal(numerator);
  const n = BigInt(numerator);
  const d = BigInt(denominator);
  return d === 0n || gcdBig(n, d) !== 1n ? null : exact(n, d);
}

// ---------------------------------------------------------------------------------------------------------------
// Schema
// ---------------------------------------------------------------------------------------------------------------

const NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
const PLACEHOLDER = /\{([A-Za-z_][A-Za-z0-9_]*)(?::(signed))?\}/g;
const MAX_DECIMALS = 10;

export const TemplateParamSchema = z.object({
  type: z.enum(["int", "decimal"]),
  min: z.number(),
  max: z.number(),
  /** Decimal places a "decimal" parameter is drawn with; defaults to 1. */
  decimals: z.number().int().min(0).max(MAX_DECIMALS).optional(),
  /** Never draw zero (a divisor, a coefficient that must exist). */
  nonzero: z.boolean().optional(),
});
export type TemplateParam = z.infer<typeof TemplateParamSchema>;

const ExpressionSchema = z.string().min(1).max(MAX_EXPRESSION_LENGTH);

export const QuestionTemplateSchema = z
  .object({
    id: z.string().min(1),
    version: z.number().int().min(1),
    kind: z.enum(["multiple_choice", "exact_value"]),
    /** Text with {name} placeholders; {name:signed} renders "+ 3" or "- 3" for readable polynomials. */
    prompt: z.string().min(1),
    params: z.record(z.string(), TemplateParamSchema),
    /** Evaluated in order; each may use the parameters and earlier derived values. */
    derived: z.array(z.object({ name: z.string(), expr: ExpressionSchema })),
    answer: z.object({
      expr: ExpressionSchema,
      format: z.enum(["integer", "decimal", "fraction"]),
      decimals: z.number().int().min(0).max(MAX_DECIMALS).optional(),
      unit: z.string().min(1).optional(),
    }),
    /** Wrong-method expressions: each is what a student gets by applying a specific misconception. */
    distractors: z.array(z.object({ misconception_key: z.string().min(1), expr: ExpressionSchema })),
    rule: z.object({
      tolerance_rel: z.number().min(0),
      tolerance_abs: z.number().min(0),
      sigfigs: z.number().int().min(1).optional(),
    }),
  })
  .superRefine((t, ctx) => {
    const reserved = new Set([...FUNCTIONS.keys(), ...CONSTANTS.keys()]);
    const seen = new Set<string>();
    const named = [
      ...Object.keys(t.params).map((name) => ({ name, path: ["params", name] })),
      ...t.derived.map((d, i) => ({ name: d.name, path: ["derived", i, "name"] })),
    ];
    for (const { name, path } of named) {
      if (!NAME_PATTERN.test(name)) ctx.addIssue({ code: "custom", message: `"${name}" is not a valid name`, path });
      else if (reserved.has(name)) ctx.addIssue({ code: "custom", message: `"${name}" is a reserved name`, path });
      else if (seen.has(name)) ctx.addIssue({ code: "custom", message: `"${name}" is defined twice`, path });
      seen.add(name);
    }
    const expressions: { expr: string; path: (string | number)[] }[] = [
      ...t.derived.map((d, i) => ({ expr: d.expr, path: ["derived", i, "expr"] })),
      { expr: t.answer.expr, path: ["answer", "expr"] },
      ...t.distractors.map((d, i) => ({ expr: d.expr, path: ["distractors", i, "expr"] })),
    ];
    for (const { expr, path } of expressions) {
      try {
        parseTemplateExpression(expr);
      } catch (error) {
        if (!(error instanceof TemplateError)) throw error;
        ctx.addIssue({ code: "custom", message: error.message, path });
      }
    }
  });
export type QuestionTemplate = z.infer<typeof QuestionTemplateSchema>;

// ---------------------------------------------------------------------------------------------------------------
// Instantiation
// ---------------------------------------------------------------------------------------------------------------

/** Deterministic PRNG (mulberry32): the same seed always yields the same question. */
function createRng(seed: number): () => number {
  if (!Number.isFinite(seed)) throw new TemplateError("seed must be a finite number");
  let state = Math.floor(seed) >>> 0;
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  // Sequential seeds start from nearby states; discarding the first draws decorrelates them.
  next();
  next();
  return next;
}

function randomInt(rng: () => number, lo: number, hi: number): number {
  return lo + Math.floor(rng() * (hi - lo + 1));
}

const MAX_NONZERO_TRIES = 64;

function drawParam(name: string, p: TemplateParam, rng: () => number): TemplateValue {
  if (p.min > p.max) throw new TemplateError(`parameter "${name}" has min greater than max`);
  const places = p.type === "int" ? 0 : (p.decimals ?? 1);
  if (p.type === "int" && !(Number.isInteger(p.min) && Number.isInteger(p.max))) {
    throw new TemplateError(`integer parameter "${name}" needs whole-number bounds`);
  }
  const scale = 10 ** places;
  const lo = Math.round(p.min * scale);
  const hi = Math.round(p.max * scale);
  if (!Number.isSafeInteger(lo) || !Number.isSafeInteger(hi)) throw new TemplateError(`parameter "${name}" range is too large`);
  if (p.nonzero === true && lo === 0 && hi === 0) throw new TemplateError(`parameter "${name}" is nonzero but its range is only 0`);
  for (let tries = 0; tries < MAX_NONZERO_TRIES; tries += 1) {
    const k = randomInt(rng, lo, hi);
    if (p.nonzero !== true || k !== 0) return exact(BigInt(k), BigInt(scale));
  }
  throw new TemplateError(`could not draw a nonzero value for parameter "${name}"`);
}

export function templatePlaceholders(prompt: string): string[] {
  return [...prompt.matchAll(PLACEHOLDER)].map((m) => m[1] ?? "");
}

function fillPrompt(prompt: string, scope: ReadonlyMap<string, TemplateValue>): string {
  return prompt.replace(PLACEHOLDER, (_match, name: string, modifier: string | undefined) => {
    const v = scope.get(name);
    if (v === undefined) throw new TemplateError(`prompt placeholder "{${name}}" is not a parameter or derived value`);
    if (modifier === undefined) return displayValue(v);
    return compare(v, exact(0n)) < 0 ? `- ${displayValue(negate(v))}` : `+ ${displayValue(v)}`;
  });
}

export interface TemplateOption {
  readonly id: string;
  readonly text: string;
  /** Set on distractor options: the misconception that produces this wrong answer. */
  readonly misconception_key?: string;
}

export interface InstantiatedQuestion {
  readonly templateId: string;
  readonly version: number;
  readonly seed: number;
  /** The drawn parameter values, so a stored question can be re-checked or traced without the random generator. */
  readonly params: Readonly<Record<string, number>>;
  readonly prompt: string;
  /** The answer key, formatted per `answer.format` and without its unit. */
  readonly answer: string;
  readonly unit?: string;
  /** Multiple choice only: the answer plus up to 3 distinct distractors, shuffled; empty for exact_value. */
  readonly options: readonly TemplateOption[];
  readonly correctOptionId: string | null;
  readonly rule: QuestionTemplate["rule"];
}

interface DistractorFailure {
  readonly misconception_key: string;
  readonly message: string;
}

interface Built {
  readonly question: InstantiatedQuestion;
  readonly value: TemplateValue;
  readonly failures: readonly DistractorFailure[];
}

const OPTION_IDS = ["a", "b", "c", "d"] as const;
const MAX_DISTRACTORS = OPTION_IDS.length - 1;

function evaluateScope(template: QuestionTemplate, params: ReadonlyMap<string, TemplateValue>): Map<string, TemplateValue> {
  const scope = new Map(params);
  for (const d of template.derived) scope.set(d.name, evaluateNode(parseTemplateExpression(d.expr), scope));
  return scope;
}

function build(template: QuestionTemplate, seed: number): Built {
  const rng = createRng(seed);
  const params = new Map<string, TemplateValue>();
  for (const [name, p] of Object.entries(template.params)) params.set(name, drawParam(name, p, rng));
  const scope = evaluateScope(template, params);

  const { format, decimals, unit } = template.answer;
  const value = evaluateNode(parseTemplateExpression(template.answer.expr), scope);
  const answer = formatTemplateValue(value, format, decimals);

  const failures: DistractorFailure[] = [];
  const picked: { text: string; key: string }[] = [];
  if (template.kind === "multiple_choice") {
    const parsed = template.distractors.map((d) => ({ key: d.misconception_key, tree: parseTemplateExpression(d.expr) }));
    const seen = new Set([answer]);
    for (const { key, tree } of parsed) {
      if (picked.length === MAX_DISTRACTORS) break;
      let text: string;
      try {
        text = formatTemplateValue(evaluateNode(tree, scope), format, decimals);
      } catch (error) {
        if (!(error instanceof TemplateMathError)) throw error;
        failures.push({ misconception_key: key, message: error.message });
        continue;
      }
      if (seen.has(text)) continue;
      seen.add(text);
      picked.push({ text, key });
    }
  }

  let options: TemplateOption[] = [];
  let correctOptionId: string | null = null;
  if (template.kind === "multiple_choice") {
    const withUnit = (text: string): string => (unit === undefined ? text : `${text} ${unit}`);
    const candidates = [{ text: answer, key: undefined as string | undefined }, ...picked];
    for (let i = candidates.length - 1; i > 0; i -= 1) {
      const j = randomInt(rng, 0, i);
      const swap = candidates[i];
      const other = candidates[j];
      if (swap === undefined || other === undefined) throw new TemplateError("option shuffle out of range");
      candidates[i] = other;
      candidates[j] = swap;
    }
    options = candidates.map((c, i) => ({
      id: OPTION_IDS[i] ?? "",
      text: withUnit(c.text),
      ...(c.key === undefined ? {} : { misconception_key: c.key }),
    }));
    correctOptionId = options.find((o) => o.misconception_key === undefined)?.id ?? null;
  }

  const question: InstantiatedQuestion = {
    templateId: template.id,
    version: template.version,
    seed,
    params: Object.fromEntries([...params].map(([name, v]) => [name, templateValueToNumber(v)])),
    prompt: fillPrompt(template.prompt, scope),
    answer,
    ...(unit === undefined ? {} : { unit }),
    options,
    correctOptionId,
    rule: template.rule,
  };
  return { question, value, failures };
}

/** Draws parameters from `seed`, computes the answer and distractors in code, and renders the question. */
export function instantiate(template: QuestionTemplate, seed: number): InstantiatedQuestion {
  return build(template, seed).question;
}

/** The key for explicit parameter values (a worked example, a re-check); no randomness involved. */
export function solveTemplate(template: QuestionTemplate, values: Readonly<Record<string, number>>): { answer: string } {
  const params = new Map<string, TemplateValue>();
  for (const name of Object.keys(template.params)) {
    const raw = values[name];
    if (raw === undefined) throw new TemplateError(`missing value for parameter "${name}"`);
    params.set(name, numberToValue(raw));
  }
  const scope = evaluateScope(template, params);
  const value = evaluateNode(parseTemplateExpression(template.answer.expr), scope);
  return { answer: formatTemplateValue(value, template.answer.format, template.answer.decimals) };
}

// ---------------------------------------------------------------------------------------------------------------
// Approval
// ---------------------------------------------------------------------------------------------------------------

export interface TemplateApproval {
  readonly ok: boolean;
  readonly problems: string[];
}

const DEFAULT_APPROVAL_SEEDS = 200;
/** Share of seeds allowed to yield fewer than 3 distinct distractors before the template is rejected. */
const MAX_SHORT_DISTRACTOR_SHARE = 0.05;

function staticProblems(t: QuestionTemplate): string[] {
  const problems: string[] = [];
  const available = new Set(Object.keys(t.params));
  for (const [name, p] of Object.entries(t.params)) {
    if (p.min > p.max) problems.push(`parameter "${name}" has min ${String(p.min)} greater than max ${String(p.max)}`);
    else if (p.type === "int" && !(Number.isInteger(p.min) && Number.isInteger(p.max))) {
      problems.push(`integer parameter "${name}" needs whole-number bounds`);
    } else if (p.nonzero === true && p.min === 0 && p.max === 0) {
      problems.push(`parameter "${name}" is nonzero but its range is only 0`);
    }
  }
  const check = (where: string, expr: string): void => {
    for (const name of collectNames(parseTemplateExpression(expr), new Set())) {
      if (!available.has(name) && !CONSTANTS.has(name)) problems.push(`${where} uses "${name}", which is not defined before it`);
    }
  };
  for (const d of t.derived) {
    check(`derived "${d.name}"`, d.expr);
    available.add(d.name);
  }
  check("answer", t.answer.expr);
  for (const d of t.distractors) check(`distractor "${d.misconception_key}"`, d.expr);
  for (const name of templatePlaceholders(t.prompt)) {
    if (!available.has(name)) problems.push(`prompt placeholder "{${name}}" is not a parameter or derived value`);
  }
  return problems;
}

/**
 * Property checks over many seeds. A template that passes can be instantiated without surprises; it still needs a
 * human to confirm the formula itself is the right one.
 */
export function approveTemplate(template: unknown, options: { seeds?: number } = {}): TemplateApproval {
  const seeds = Math.max(1, Math.floor(options.seeds ?? DEFAULT_APPROVAL_SEEDS));
  const parsed = QuestionTemplateSchema.safeParse(template);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `schema: ${i.path.join(".") || "(root)"}: ${i.message}`);
    return { ok: false, problems };
  }
  const t = parsed.data;
  const problems = staticProblems(t);
  if (problems.length > 0) return { ok: false, problems };

  const errors = new Map<string, { count: number; firstSeed: number }>();
  const note = (message: string, seed: number): void => {
    const existing = errors.get(message);
    if (existing === undefined) errors.set(message, { count: 1, firstSeed: seed });
    else existing.count += 1;
  };
  let shortOfDistractors = 0;

  for (let seed = 0; seed < seeds; seed += 1) {
    let built: Built;
    try {
      built = build(t, seed);
      const again = build(t, seed);
      if (JSON.stringify(built.question) !== JSON.stringify(again.question)) note("the same seed produced different questions", seed);
    } catch (error) {
      if (!(error instanceof TemplateError)) throw error;
      note(`evaluation failed: ${error.message}`, seed);
      continue;
    }
    const { question, value, failures } = built;
    const readBack = parseFormattedAnswer(question.answer, t.answer.format);
    if (readBack === null) note(`answer "${question.answer}" does not parse back as ${t.answer.format}`, seed);
    else if (!roundTripsWithin(readBack, value, t.answer.format, t.answer.decimals)) {
      note(`answer "${question.answer}" does not match the computed value`, seed);
    }
    for (const f of failures) note(`distractor "${f.misconception_key}" failed: ${f.message}`, seed);
    if (t.kind === "multiple_choice" && question.options.length < MAX_DISTRACTORS + 1) shortOfDistractors += 1;
  }

  for (const [message, { count, firstSeed }] of errors) {
    problems.push(`${message} (${String(count)} of ${String(seeds)} seeds, first at seed ${String(firstSeed)})`);
  }
  if (shortOfDistractors / seeds > MAX_SHORT_DISTRACTOR_SHARE) {
    problems.push(`fewer than 3 distinct distractors on ${String(shortOfDistractors)} of ${String(seeds)} seeds`);
  }
  return { ok: problems.length === 0, problems };
}

function roundTripsWithin(readBack: TemplateValue, value: TemplateValue, format: AnswerFormat, decimals: number | undefined): boolean {
  const a = toFloat(readBack);
  const b = toFloat(value);
  const halfUnit = format === "decimal" ? 0.5 * 10 ** -(decimals ?? DEFAULT_DECIMALS) : 0;
  return Math.abs(a - b) <= halfUnit + 1e-9 * Math.max(1, Math.abs(b));
}

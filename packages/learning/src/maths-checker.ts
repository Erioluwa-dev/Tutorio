import type { CompareRule, MathChecker, MathVerdict } from "@tutorio/core";
import type { CodeRunner } from "./sandbox";

/** Longest expression (key or answer) the checker will look at. */
export const MAX_EXPRESSION_CHARS = 200;

// Runs inside the Pyodide sandbox with SymPy loaded. The student's text never reaches eval as written:
// it is rewritten token by token from a small grammar (numbers, a whitelist of names, + - * / ^ and brackets),
// so it cannot hold attribute access, strings, calls to anything but the whitelisted functions, or dunder names.
// SymPy's parser then builds an unevaluated tree that is size- and exponent-checked before anything is evaluated.
const CHECKER_PY = String.raw`
import base64, json, re
import sympy
from sympy.parsing.sympy_parser import parse_expr, standard_transformations, rationalize

MAX_LEN = 200
MAX_TOKENS = 80
MAX_NODES = 300
MAX_EXPONENT = 100
MAX_SCI_EXPONENT = 300

FUNCS = {
    "sqrt": sympy.sqrt, "sin": sympy.sin, "cos": sympy.cos, "tan": sympy.tan,
    "asin": sympy.asin, "acos": sympy.acos, "atan": sympy.atan,
    "exp": sympy.exp, "ln": sympy.log, "log": sympy.log, "abs": sympy.Abs,
}
CONSTS = {"pi": sympy.pi, "e": sympy.E}
SAFE = {**FUNCS, **CONSTS}
REPLACE = {
    "−": "-", "–": "-", "×": "*", "·": "*", "⋅": "*", "÷": "/",
    "π": "pi", "√": "sqrt", "²": "^2", "³": "^3",
    "[": "(", "]": ")", "{": "(", "}": ")",
}
TOKEN = re.compile(r"\s*(?:(\d+\.?\d*(?:[eE][-+]?\d+)?|\.\d+(?:[eE][-+]?\d+)?)|([A-Za-z]+)|(\*\*|[-+*/^()])|(\S))")


class Reject(Exception):
    pass


def to_python(text):
    if len(text) > MAX_LEN:
        raise Reject("too long")
    for a, b in REPLACE.items():
        text = text.replace(a, b)
    text = text.strip()
    if re.fullmatch(r"[-+]?\d{1,3}(,\d{3})+(\.\d+)?", text):
        text = text.replace(",", "")
    toks = []
    pos = 0
    while pos < len(text):
        m = TOKEN.match(text, pos)
        if m is None:
            break
        pos = m.end()
        num, word, op, bad = m.groups()
        if bad is not None:
            raise Reject("character not allowed")
        if num is not None:
            # 1e999999999 would make SymPy build a number with a billion digits.
            sci = re.search(r"[eE]([-+]?\d+)$", num)
            if sci is not None and abs(int(sci.group(1))) > MAX_SCI_EXPONENT:
                raise Reject("number too large")
            toks.append(("num", num))
        elif word is not None:
            if word in SAFE:
                toks.append(("fn" if word in FUNCS else "const", word))
            elif len(word) <= 3:
                for ch in word:
                    toks.append(("sym", ch))
            else:
                raise Reject("unknown name")
        else:
            toks.append(("op", "**" if op == "^" else op))
        if len(toks) > MAX_TOKENS:
            raise Reject("too long")
    if not toks:
        raise Reject("empty")
    out = []
    prev = None
    for kind, val in toks:
        if prev is not None:
            pk, pv = prev
            left_end = pk in ("num", "sym", "const") or (pk == "op" and pv == ")")
            right_start = kind in ("sym", "const", "fn") or (kind == "num" and pk == "op" and pv == ")") or (kind == "op" and val == "(")
            if left_end and right_start:
                out.append("*")
            elif pk == "fn" and not (kind == "op" and val == "("):
                raise Reject("function needs brackets")
        out.append("Symbol('" + val + "')" if kind == "sym" else val)
        prev = (kind, val)
    if prev[0] == "fn":
        raise Reject("function needs brackets")
    return " ".join(out)


def parse(text):
    src = to_python(text)
    glb = {"Add": sympy.Add, "Mul": sympy.Mul, "Pow": sympy.Pow, "Symbol": sympy.Symbol, "Integer": sympy.Integer, "Float": sympy.Float, "Rational": sympy.Rational, "Number": sympy.Number}
    glb.update(SAFE)
    tree = parse_expr(src, local_dict={}, global_dict=glb, transformations=standard_transformations + (rationalize,), evaluate=False)
    if not isinstance(tree, sympy.Basic):
        raise Reject("not an expression")
    count = 0
    for node in sympy.preorder_traversal(tree):
        count += 1
        if count > MAX_NODES:
            raise Reject("too large")
        if isinstance(node, sympy.Pow):
            ex = node.args[1]
            if any(isinstance(n, sympy.Pow) for n in sympy.preorder_traversal(ex)):
                raise Reject("nested powers")
            if ex.is_number and abs(ex.evalf()) > MAX_EXPONENT:
                raise Reject("exponent too large")
    value = tree.doit()
    if value.has(sympy.zoo, sympy.nan, sympy.oo, -sympy.oo):
        raise Reject("undefined")
    return value


# (factor to SI, exponents of m, kg, s, A, K, mol)
def dim(f, m=0, kg=0, s=0, a=0, k=0, mol=0):
    return (f, (m, kg, s, a, k, mol))


UNITS = {
    "m": dim(1, m=1), "g": dim(1e-3, kg=1), "s": dim(1, s=1), "A": dim(1, a=1), "K": dim(1, k=1), "mol": dim(1, mol=1),
    "N": dim(1, 1, 1, -2), "J": dim(1, 2, 1, -2), "W": dim(1, 2, 1, -3), "Pa": dim(1, -1, 1, -2),
    "V": dim(1, 2, 1, -3, -1), "ohm": dim(1, 2, 1, -3, -2), "Hz": dim(1, s=-1), "C": dim(1, s=1, a=1),
    "L": dim(1e-3, m=3), "min": dim(60, s=1), "h": dim(3600, s=1), "eV": dim(1.602176634e-19, 2, 1, -2),
    "atm": dim(101325, -1, 1, -2), "bar": dim(1e5, -1, 1, -2), "ft": dim(0.3048, m=1), "inch": dim(0.0254, m=1),
    "mile": dim(1609.344, m=1),
}
WORDS = {
    "metre": "m", "metres": "m", "meter": "m", "meters": "m", "gram": "g", "grams": "g", "second": "s", "seconds": "s",
    "sec": "s", "secs": "s", "amp": "A", "amps": "A", "ampere": "A", "amperes": "A", "kelvin": "K", "mole": "mol",
    "moles": "mol", "newton": "N", "newtons": "N", "joule": "J", "joules": "J", "watt": "W", "watts": "W",
    "pascal": "Pa", "pascals": "Pa", "volt": "V", "volts": "V", "ohms": "ohm", "hertz": "Hz", "coulomb": "C",
    "litre": "L", "litres": "L", "liter": "L", "liters": "L", "hour": "h", "hours": "h", "hr": "h", "minute": "min",
    "minutes": "min", "mins": "min", "foot": "ft", "feet": "ft", "inches": "inch", "in": "inch", "miles": "mile",
}
PREFIXES = {"n": 1e-9, "u": 1e-6, "m": 1e-3, "c": 1e-2, "k": 1e3, "M": 1e6, "G": 1e9}
LOWER = {k.lower(): k for k in UNITS}
LOWER.update({k.lower(): v for k, v in WORDS.items()})
ALIASES = {"ms-1": "m/s", "ms-2": "m/s^2", "m s-1": "m/s", "m s-2": "m/s^2"}
UNIT_REPLACE = {"·": " ", "⋅": " ", "*": " ", "²": "^2", "³": "^3", "⁻¹": "^-1", "⁻²": "^-2",
                "Ω": "ohm", "µ": "u", "μ": "u", "°": ""}


def base_unit(name):
    if name in UNITS:
        return UNITS[name]
    if name in WORDS:
        return UNITS[WORDS[name]]
    low = name.lower()
    if low in LOWER:
        return UNITS[LOWER[low]]
    return None


def unit_atom(name):
    hit = base_unit(name)
    if hit is not None:
        return hit
    if len(name) > 1 and name[0] in PREFIXES:
        rest = base_unit(name[1:])
        if rest is not None:
            return (rest[0] * PREFIXES[name[0]], rest[1])
    raise Reject("unknown unit")


def parse_unit(text):
    t = text.strip()
    for a, b in UNIT_REPLACE.items():
        t = t.replace(a, b)
    t = ALIASES.get(re.sub(r"\s+", " ", t.lower()), t)
    if not t or len(t) > 40:
        raise Reject("bad unit")
    factor = 1.0
    dims = [0] * 6
    for i, part in enumerate(t.split("/")):
        sign = 1 if i == 0 else -1
        names = part.split()
        if not names:
            raise Reject("bad unit")
        for tok in names:
            m = re.fullmatch(r"([A-Za-z]+)\^?([-+]?\d)?", tok)
            if m is None:
                raise Reject("bad unit")
            f, d = unit_atom(m.group(1))
            power = sign * int(m.group(2) or 1)
            factor *= f ** power
            for j in range(6):
                dims[j] += d[j] * power
    return factor, tuple(dims)


NUM_UNIT = re.compile(r"\s*([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?(?:\s*/\s*(?:\d+\.?\d*|\.\d+))?)\s*(.*)", re.S)


def split_unit(text):
    m = NUM_UNIT.fullmatch(text)
    if m is None or not m.group(2).strip():
        return text, None
    return m.group(1), m.group(2)


def close(x, y, rel, absol):
    if x == y:
        return True
    return abs(x - y) <= absol or abs(x - y) <= max(abs(x), abs(y)) * rel


def same(a, b, rel, absol):
    d = a - b
    if d == 0:
        return True
    if a.free_symbols or b.free_symbols:
        d = sympy.expand(d)
        if d == 0:
            return True
        d = sympy.simplify(d)
        return d == 0 or d.equals(0) is True
    if sympy.simplify(d) == 0:
        return True
    x, y = complex(a.evalf(30)), complex(b.evalf(30))
    if x.imag != 0 or y.imag != 0:
        return False
    return close(x.real, y.real, rel, absol)


def check(payload):
    exp, res = payload["expected"], payload["response"]
    rel, absol = payload.get("relTol", 1e-9), payload.get("absTol", 1e-9)
    try:
        exp_unit = res_unit = None
        if payload.get("allowUnits"):
            exp, exp_unit = split_unit(exp)
            res, res_unit = split_unit(res)
        a, b = parse(exp), parse(res)
        if exp_unit is not None and res_unit is not None:
            fa, da = parse_unit(exp_unit)
            fb, db = parse_unit(res_unit)
            if da != db:
                return "not_equivalent"
            a, b = a * sympy.Float(fa), b * sympy.Float(fb)
        elif res_unit is not None:
            parse_unit(res_unit)
        return "equivalent" if same(a, b, rel, absol) else "not_equivalent"
    except Exception:
        return "unparseable"


print(check(json.loads(base64.b64decode(PAYLOAD).decode("utf-8"))))
`;

const FUNCTION_WORDS = new Set(["sqrt", "asin", "acos", "atan"]);
const UNIT_WORDS = /^(metres?|meters?|grams?|seconds?|newtons?|joules?|watts?|volts?|ohms?|pascals?|moles?|litres?|liters?|hours?|minutes?|amps?|amperes?|miles?|inch|hertz)$/;

/**
 * Cheap pre-filter: skip the sandbox for text that cannot be maths (sentences, plain words, empty). A key must
 * also carry a digit, operator or pi, so word answers such as "cat" never match "act" as a product of letters.
 */
export function looksLikeMaths(s: string, isKey = false): boolean {
  const t = s.trim();
  if (t === "" || t.length > MAX_EXPRESSION_CHARS) return false;
  if (!/^[0-9a-zA-Z\s+\-*/^().,\u00d7\u00f7\u00b7\u22c5\u2212\u00b2\u00b3\u03c0\u221a[\]{}\u00b5\u03bc\u03a9\u00b0]+$/.test(t)) return false;
  const words = t.match(/[A-Za-z]{4,}/g) ?? [];
  if (!words.every((w) => FUNCTION_WORDS.has(w.toLowerCase()) || UNIT_WORDS.test(w.toLowerCase()))) return false;
  return !isKey || /[0-9+\-*/^()\u03c0\u221a]/.test(t);
}

/** The sandbox program for one check; exported so tests can feed the Python side input the pre-filter would stop. */
export function buildCheckProgram(payload: unknown): string {
  const b64 = Buffer.from(JSON.stringify(payload), "utf8").toString("base64");
  return `PAYLOAD = "${b64}"\n${CHECKER_PY}`;
}

/**
 * The maths checker (T-002): SymPy in the sandbox decides whether a student's expression equals the key, with
 * unit conversion when the question has a unit. Null when there is no sandbox; grading then keeps its exact match.
 */
export function createMathChecker(runner: CodeRunner | null): MathChecker | null {
  if (runner === null) return null;
  return {
    async check({ expected, response, rule }: { expected: string; response: string; rule?: CompareRule }): Promise<MathVerdict> {
      if (!looksLikeMaths(expected, true) || !looksLikeMaths(response)) return "unparseable";
      const payload = {
        expected,
        response,
        ...(rule?.relTol !== undefined && { relTol: rule.relTol }),
        ...(rule?.absTol !== undefined && { absTol: rule.absTol }),
        ...(rule?.allowUnits === true && { allowUnits: true }),
      };
      const [result] = await runner.run([buildCheckProgram(payload)], { sympy: true });
      if (result === undefined || !result.ok) throw new Error("maths checker unavailable");
      const verdict = result.stdout.trim();
      return verdict === "equivalent" || verdict === "not_equivalent" ? verdict : "unparseable";
    },
  };
}

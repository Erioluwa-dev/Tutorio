import { WORKING_LIMITS, type CompareRule, type MathChecker, type MathVerdict, type StepResult } from "@tutorio/core";
import type { CodeRunner } from "./sandbox";

/** Longest expression (key or answer) the checker will look at. */
export const MAX_EXPRESSION_CHARS = WORKING_LIMITS.maxLineChars;
/** Most lines of working sent to the sandbox. */
export const MAX_WORKING_LINES = WORKING_LIMITS.maxLines;

// Runs inside the Pyodide sandbox with SymPy loaded. The student's text never reaches eval as written:
// it is rewritten token by token from a small grammar (numbers, a whitelist of names, + - * / ^ and brackets),
// so it cannot hold attribute access, strings, calls to anything but the whitelisted functions, or dunder names.
// SymPy's parser then builds an unevaluated tree that is size- and exponent-checked before anything is evaluated.
const CHECKER_PY = String.raw`
import base64, json, re, time
from decimal import Decimal, ROUND_HALF_UP, getcontext
T0 = time.monotonic()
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


def parse_full(text):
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
    return value, tree


def parse(text):
    return parse_full(text)[0]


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


MAX_ELEMS = 10
MAX_LINES = 30
BUDGET_S = 30
SOLVE_DEGREE = 4
getcontext().prec = 60
TOL = {"rel": 1e-9, "abs": 1e-9}

SPLIT = re.compile(r"\s+(?:or|and)\s+|[;,]", re.I)
THOUSANDS = re.compile(r"[-+]?\d{1,3}(,\d{3})+(\.\d+)?")


def over_budget():
    return time.monotonic() - T0 > BUDGET_S


def expand_pm(piece):
    t = piece.replace("+/-", "±").replace("+-", "±")
    if "±" not in t:
        return [piece]
    if t.count("±") > 1:
        raise Reject("too many plus-minus signs")
    head, tail = t.split("±")
    if head.strip() == "" or head.rstrip().endswith("="):
        return [head + "(" + tail + ")", head + "-(" + tail + ")"]
    return [head + "+(" + tail + ")", head + "-(" + tail + ")"]


def split_pieces(text):
    t = text.strip()
    if len(t) > MAX_LEN:
        raise Reject("too long")
    if len(t) >= 2 and t[0] == "{" and t[-1] == "}":
        t = t[1:-1]
    if THOUSANDS.fullmatch(t):
        parts = [t]
    else:
        parts = [p.strip() for p in SPLIT.split(t)]
    if len(parts) > MAX_ELEMS or any(p == "" for p in parts):
        raise Reject("bad list")
    out = []
    for p in parts:
        out.extend(expand_pm(p))
    if len(out) > MAX_ELEMS:
        raise Reject("too many")
    return out


def parse_piece(text):
    n = text.count("=")
    if n == 0:
        v, tr = parse_full(text)
        return {"kind": "expr", "text": text, "value": v, "tree": tr}
    if n > 1:
        raise Reject("chained equals")
    l, r = text.split("=")
    lv, lt = parse_full(l)
    rv, rt = parse_full(r)
    if isinstance(lv, sympy.Symbol) and not rv.free_symbols:
        return {"kind": "val", "text": r, "value": rv, "tree": rt, "var": lv.name}
    if isinstance(rv, sympy.Symbol) and not lv.free_symbols:
        return {"kind": "val", "text": l, "value": lv, "tree": lt, "var": rv.name}
    return {"kind": "eq", "text": text, "f": lv - rv, "lv": lv, "rv": rv}


def parse_answer(text):
    return [parse_piece(p) for p in split_pieces(text)]


def is_num(el):
    return el["kind"] != "eq" and not el["value"].free_symbols


# ---------- equality of answers ----------

def dec_info(text):
    m = re.fullmatch(r"\s*[-+]?(\d*)(?:\.(\d*))?\s*", text)
    if m is None or (m.group(1) == "" and (m.group(2) or "") == ""):
        return None
    return m.group(1), m.group(2)


def sig_options(info):
    ip, fp = info
    digits = (ip + (fp or "")).lstrip("0")
    if digits == "":
        return [1]
    if fp is not None and fp != "":
        return [len(digits)]
    return list(range(len(digits.rstrip("0")) or 1, len(digits) + 1))


def rounds_to(text, key):
    # True when the decimal text is the key correctly rounded to the text's own precision (half up).
    info = dec_info(text)
    if info is None or key.free_symbols:
        return False
    try:
        k = Decimal(str(key.evalf(40)))
        t = Decimal(text.strip())
    except Exception:
        return False
    ip, fp = info
    if fp is not None and fp != "":
        if k.quantize(Decimal(1).scaleb(-len(fp)), rounding=ROUND_HALF_UP) == t:
            return True
    elif fp is not None or True:
        if k.quantize(Decimal(1), rounding=ROUND_HALF_UP) == t:
            return True
    if k != 0:
        for sf in sig_options(info):
            q = Decimal(1).scaleb(k.adjusted() - sf + 1)
            if k.quantize(q, rounding=ROUND_HALF_UP) == t:
                return True
    return False


def elem_eq(a, b, rule=None):
    ka, kb = a["kind"], b["kind"]
    if ka == "eq" or kb == "eq":
        return ka == kb and eq_equiv(a, b)
    if ka == "val" and kb == "val" and a["var"] != b["var"]:
        return False
    if same(a["value"], b["value"], TOL["rel"], TOL["abs"]):
        return True
    if rule is not None and rule.get("form") in ("exact", "decimal") and is_num(a) and is_num(b):
        return rounds_to(b["text"], a["value"])
    return False


def eq_equiv(a, b):
    fa, fb = sympy.expand(a["f"]), sympy.expand(b["f"])
    if fa == 0 or fb == 0:
        return fa == 0 and fb == 0
    ratio = sympy.cancel(sympy.together(fa / fb))
    return ratio.is_number and ratio != 0 and not ratio.has(sympy.zoo, sympy.nan)


def dedupe(els):
    out = []
    for e in els:
        if not any(elem_eq(e, o) for o in out):
            out.append(e)
    return out


def solutions(els):
    if all(e["kind"] != "eq" for e in els):
        names = {e["var"] for e in els if e["kind"] == "val"}
        if len(names) > 1:
            return None
        return (next(iter(names)) if names else None), [e["value"] for e in els if not e["value"].free_symbols]
    if len(els) != 1:
        return None
    f = sympy.expand(els[0]["f"])
    syms = list(f.free_symbols)
    if len(syms) != 1:
        return None
    x = syms[0]
    try:
        p = sympy.Poly(f, x)
    except Exception:
        return None
    if p.degree() < 1 or p.degree() > SOLVE_DEGREE:
        return None
    return x.name, sympy.solve(f, x)


def sets_equal(a, b):
    if a is None or b is None:
        return False
    (va, xs), (vb, ys) = a, b
    if va is not None and vb is not None and va != vb:
        return False
    xs, ys = list(xs), list(ys)
    if len(xs) != len(ys):
        return False
    used = [False] * len(ys)
    for x in xs:
        for j, y in enumerate(ys):
            if not used[j] and same(x, y, TOL["rel"], TOL["abs"]):
                used[j] = True
                break
        else:
            return False
    return True


def matching(A, B, rule):
    if len(A) != len(B):
        return False
    used = [False] * len(B)
    for a in A:
        for j, b in enumerate(B):
            if not used[j] and elem_eq(a, b, rule):
                used[j] = True
                break
        else:
            return False
    return True


def answers_equal(A, B, rule=None):
    A, B = dedupe(A), dedupe(B)
    if matching(A, B, rule):
        return True
    if any(e["kind"] == "eq" for e in A + B):
        return sets_equal(solutions(A), solutions(B))
    return False


# ---------- forms ----------

def struct_same(a, b):
    if type(a) is not type(b):
        return False
    if isinstance(a, (sympy.Add, sympy.Mul)):
        return sorted(map(str, a.args)) == sorted(map(str, b.args))
    return a == b


def folded(node):
    if node.is_Atom or node.free_symbols:
        return True
    if isinstance(node, sympy.Pow) and node.args[0].is_Integer and node.args[1] == -1 and node.args[0] > 1:
        return True
    if isinstance(node, sympy.Mul):
        rest = [a for a in node.args if a != -1]
        if len(rest) == 1 and len(node.args) == 2:
            return folded(rest[0])
        if len(node.args) == 2 and node.args[0].is_Integer and isinstance(node.args[1], sympy.Pow) and node.args[1].args[0].is_Integer and node.args[1].args[1] == -1:
            val = node.doit()
            return val.is_Rational and not val.is_Integer and val.q == node.args[1].args[0] and val.p == node.args[0]
    return struct_same(node, node.doit())


def terms_combine(node):
    return len(sympy.Add(*[a.doit() for a in node.args]).as_ordered_terms()) < len(node.args)


def is_simplified(tree):
    count = 0
    for node in sympy.preorder_traversal(tree):
        count += 1
        if count > MAX_NODES:
            return True
        if not node.free_symbols and not node.is_Atom and not folded(node):
            return False
        if isinstance(node, sympy.Add) and terms_combine(node):
            return False
    v = tree.doit()
    if v.free_symbols and any(isinstance(n, sympy.Pow) and n.args[1].is_negative for n in sympy.preorder_traversal(tree)):
        num, den = sympy.fraction(sympy.together(v))
        if den != 1:
            g = sympy.gcd(num, den)
            if g != 1 and g != -1:
                return False
    return True


def is_expanded(tree):
    for node in sympy.preorder_traversal(tree):
        if isinstance(node, sympy.Mul):
            fraction = any(isinstance(a, sympy.Pow) and a.args[1].is_negative for a in node.args)
            if not fraction and any(isinstance(a, sympy.Add) for a in node.args):
                return False
        if isinstance(node, sympy.Pow) and isinstance(node.args[0], sympy.Add) and node.args[1].is_Integer and node.args[1] >= 2:
            return False
        if isinstance(node, sympy.Add) and terms_combine(node):
            return False
    return True


def irreducible(node):
    v = node.doit()
    if not v.free_symbols:
        return True
    try:
        c, facs = sympy.factor_list(v)
    except Exception:
        return True
    return c in (1, -1) and len(facs) == 1 and facs[0][1] == 1


def is_factored(node):
    if isinstance(node, sympy.Add):
        return irreducible(node)
    if isinstance(node, (sympy.Mul, sympy.Pow)):
        return all(is_factored(a) for a in node.args)
    return True


def form_ok(el, rule):
    form = rule.get("form", "any")
    if form == "any" or el["kind"] == "eq":
        return True
    text, tree = el["text"], el["tree"]
    if form == "exact":
        return re.search(r"\d\.|\.\d|\d[eE][-+]?\d", text) is None
    if form == "decimal":
        info = dec_info(text)
        if info is None:
            return False
        ip, fp = info
        if rule.get("dp") is not None:
            return len(fp or "") == rule["dp"]
        if rule.get("sigfigs") is not None:
            return rule["sigfigs"] in sig_options(info)
        return fp is not None
    if form == "simplified":
        return is_simplified(tree)
    if not tree.free_symbols:
        return True
    if form == "expanded":
        return is_expanded(tree)
    if form == "factored":
        return is_factored(tree)
    return True


# ---------- the final answer ----------

def check_units(key, res, payload):
    rel, absol = payload.get("relTol", 1e-9), payload.get("absTol", 1e-9)
    exp, exp_unit = split_unit(key)
    res, res_unit = split_unit(res)
    a, b = parse(exp), parse(res)
    if exp_unit is not None and res_unit is not None:
        fa, da = parse_unit(exp_unit)
        fb, db = parse_unit(res_unit)
        if da != db:
            return None
        a, b = a * sympy.Float(fa), b * sympy.Float(fb)
    elif res_unit is not None:
        parse_unit(res_unit)
    return res if same(a, b, rel, absol) else None


def check_answer(payload):
    keys = [payload["expected"]] + list(payload.get("accepted", []))[:10]
    TOL["rel"], TOL["abs"] = payload.get("relTol", 1e-9), payload.get("absTol", 1e-9)
    rule = {k: payload[k] for k in ("form", "dp", "sigfigs") if payload.get(k) is not None}
    if payload.get("allowUnits"):
        best = "unparseable"
        for key in keys:
            try:
                number = check_units(key, payload["response"], payload)
            except Exception:
                continue
            if number is None:
                best = "not_equivalent"
                continue
            try:
                el = parse_piece(number)
                return "equivalent" if form_ok(el, rule) else "equivalent_wrong_form"
            except Exception:
                return "equivalent"
        return best
    resp = parse_answer(payload["response"])
    best = "unparseable"
    for key in keys:
        try:
            K = parse_answer(key)
        except Exception:
            continue
        if best == "unparseable":
            best = "not_equivalent"
        if answers_equal(K, resp, rule):
            return "equivalent" if all(form_ok(e, rule) for e in dedupe(resp)) else "equivalent_wrong_form"
    return best


# ---------- working ----------

def parse_line(text, prev_els):
    t = text.strip()
    if t.startswith("="):
        if prev_els is None or len(prev_els) != 1 or prev_els[0]["kind"] != "expr":
            raise Reject("nothing to continue")
        el = parse_piece(t[1:].strip())
        if el["kind"] != "expr":
            raise Reject("not an expression")
        return [el], [prev_els[0], el]
    pieces = split_pieces(t)
    if len(pieces) > 1:
        return [parse_piece(p) for p in pieces], []
    t = pieces[0]
    n = t.count("=")
    if n >= 2:
        parts = [parse_piece(p.strip()) for p in t.split("=")]
        if any(p["kind"] != "expr" for p in parts):
            raise Reject("not an expression")
        return [parts[-1]], parts
    if n == 1:
        el = parse_piece(t)
        if el["kind"] == "eq" and sympy.expand(el["f"]) == 0:
            sides = [{"kind": "expr", "text": "", "value": el["lv"], "tree": el["lv"]}, {"kind": "expr", "text": "", "value": el["rv"], "tree": el["rv"]}]
            return [sides[1]], sides
        if el["kind"] == "eq" and not el["f"].free_symbols:
            return [el], None
        return [el], []
    els = parse_answer(t)
    return els, []


def klass(els):
    if any(e["kind"] == "eq" for e in els):
        return "eq"
    if all(is_num(e) for e in els):
        return "num"
    return "expr"


def compare_lines(prev, cur):
    kp, kc = klass(prev), klass(cur)
    if kp == "expr" and kc == "expr":
        return len(prev) == 1 and len(cur) == 1 and same(prev[0]["value"], cur[0]["value"], TOL["rel"], TOL["abs"])
    if kp == "expr" or kc == "expr":
        return None
    if kp == "num" and kc == "num":
        return answers_equal(prev, cur)
    if answers_equal(prev, cur):
        return True
    sa, sb = solutions(prev), solutions(cur)
    if sa is None or sb is None:
        return None
    return sets_equal(sa, sb)


def check_steps(payload):
    lines = payload["lines"][:MAX_LINES]
    TOL["rel"], TOL["abs"] = payload.get("relTol", 1e-9), payload.get("absTol", 1e-9)
    rule = {k: payload[k] for k in ("form", "dp", "sigfigs") if payload.get(k) is not None}
    keys = [payload["expected"]] + list(payload.get("accepted", []))[:10]
    final_ok = False
    try:
        F = parse_answer(payload["finalAnswer"])
        for key in keys:
            try:
                if answers_equal(parse_answer(key), F, rule):
                    final_ok = True
                    break
            except Exception:
                continue
    except Exception:
        pass
    results = []
    prev = None
    prev_idx = None
    for i, text in enumerate(lines):
        entry = {"line": i + 1, "verdict": "unchecked"}
        results.append(entry)
        if not isinstance(text, str) or text.strip() == "" or over_budget():
            continue
        try:
            els, chain = parse_line(text, prev)
        except Exception:
            continue
        if chain is None:
            entry["verdict"] = "invalid"
            entry["from"] = i + 1
            continue
        try:
            if len(chain) > 1 and not all(same(chain[j]["value"], chain[j + 1]["value"], TOL["rel"], TOL["abs"]) for j in range(len(chain) - 1)):
                entry["verdict"] = "invalid"
                entry["from"] = i + 1
                prev, prev_idx = None, None
                continue
            if prev is not None:
                entry["from"] = prev_idx
                ok = compare_lines(prev, els)
                if ok is None:
                    pass
                elif ok:
                    entry["verdict"] = "valid"
                else:
                    entry["verdict"] = "valid" if final_ok and any(answers_equal(parse_answer(k), els, rule) for k in keys if safe(k)) else "invalid"
                if ok is None:
                    entry.pop("from")
        except Exception:
            entry.pop("from", None)
            entry["verdict"] = "unchecked"
        prev, prev_idx = els, i + 1
    return results


def safe(k):
    try:
        parse_answer(k)
        return True
    except Exception:
        return False


def main(payload):
    if payload.get("mode") == "steps":
        return json.dumps(check_steps(payload))
    try:
        return check_answer(payload)
    except Exception:
        return "unparseable"


print(main(json.loads(base64.b64decode(PAYLOAD).decode("utf-8"))))
`;

const FUNCTION_WORDS = new Set(["sqrt", "asin", "acos", "atan"]);
const UNIT_WORDS = /^(metres?|meters?|grams?|seconds?|newtons?|joules?|watts?|volts?|ohms?|pascals?|moles?|litres?|liters?|hours?|minutes?|amps?|amperes?|miles?|inch|hertz)$/;

/**
 * Cheap pre-filter: skip the sandbox for text that cannot be maths (sentences, plain words, empty). A key must
 * also carry a digit, operator or pi, so word answers such as "cat" never match "act" as a product of letters.
 * Equals signs, plus-minus, list separators and the words "or" / "and" are allowed (equations and answer sets).
 */
export function looksLikeMaths(s: string, isKey = false): boolean {
  const t = s.trim();
  if (t === "" || t.length > MAX_EXPRESSION_CHARS) return false;
  if (!/^[0-9a-zA-Z\s+\-*/^().,;=\u00b1\u00d7\u00f7\u00b7\u22c5\u2212\u00b2\u00b3\u03c0\u221a[\]{}\u00b5\u03bc\u03a9\u00b0]+$/.test(t)) return false;
  const words = t.match(/[A-Za-z]{4,}/g) ?? [];
  if (!words.every((w) => FUNCTION_WORDS.has(w.toLowerCase()) || UNIT_WORDS.test(w.toLowerCase()))) return false;
  return !isKey || /[0-9+\-*/^()=\u00b1\u03c0\u221a]/.test(t);
}

/** The sandbox program for one check; exported so tests can feed the Python side input the pre-filter would stop. */
export function buildCheckProgram(payload: unknown): string {
  const b64 = Buffer.from(JSON.stringify(payload), "utf8").toString("base64");
  return `PAYLOAD = "${b64}"\n${CHECKER_PY}`;
}

function rulePayload(rule: CompareRule | undefined): Record<string, unknown> {
  const accepted = (rule?.accepted_answers ?? []).filter((k) => looksLikeMaths(k, true));
  return {
    ...(rule?.relTol !== undefined && { relTol: rule.relTol }),
    ...(rule?.absTol !== undefined && { absTol: rule.absTol }),
    ...(rule?.allowUnits === true && { allowUnits: true }),
    ...(rule?.form !== undefined && rule.form !== "any" && { form: rule.form }),
    ...(rule?.dp !== undefined && { dp: rule.dp }),
    ...(rule?.sigfigs !== undefined && { sigfigs: rule.sigfigs }),
    ...(accepted.length > 0 && { accepted }),
  };
}

const VERDICTS: readonly string[] = ["equivalent", "equivalent_wrong_form", "not_equivalent"];
const STEP_VERDICTS: readonly string[] = ["valid", "invalid", "unchecked"];

/**
 * The maths checker (T-002, T-010): SymPy in the sandbox decides whether a student's answer (expression, equation or
 * answer set) equals the key or any accepted answer, in the form the rule asks for, with unit conversion when the
 * question has a unit; and checks each line of the student's working against the one before it, in one run.
 * Null when there is no sandbox; grading then keeps its exact match.
 */
export function createMathChecker(runner: CodeRunner | null): MathChecker | null {
  if (runner === null) return null;
  return {
    async check({ expected, response, rule }: { expected: string; response: string; rule?: CompareRule }): Promise<MathVerdict> {
      if (!looksLikeMaths(expected, true) || !looksLikeMaths(response)) return "unparseable";
      const [result] = await runner.run([buildCheckProgram({ expected, response, ...rulePayload(rule) })], { sympy: true });
      if (result === undefined || !result.ok) throw new Error("maths checker unavailable");
      const verdict = result.stdout.trim();
      return VERDICTS.includes(verdict) ? (verdict as MathVerdict) : "unparseable";
    },

    async checkWorking({ lines, finalAnswer, expected, rule }): Promise<StepResult[]> {
      // Text that cannot be maths is blanked (left unchecked) without a trip to the sandbox.
      const sent = lines.slice(0, MAX_WORKING_LINES).map((l) => (looksLikeMaths(l) ? l : ""));
      const unchecked = sent.map((_, i): StepResult => ({ line: i + 1, verdict: "unchecked" }));
      if (sent.every((l) => l === "") || !looksLikeMaths(expected, true)) return unchecked;
      const payload = {
        mode: "steps",
        lines: sent,
        finalAnswer: looksLikeMaths(finalAnswer) ? finalAnswer : "",
        expected,
        ...rulePayload(rule),
      };
      const [result] = await runner.run([buildCheckProgram(payload)], { sympy: true });
      if (result === undefined || !result.ok) throw new Error("maths checker unavailable");
      const parsed: unknown = JSON.parse(result.stdout.trim());
      if (!Array.isArray(parsed) || parsed.length !== sent.length) throw new Error("maths checker returned no steps");
      return unchecked.map((blank, i) => {
        const r = parsed[i] as { verdict?: unknown; from?: unknown } | undefined;
        const verdict = typeof r?.verdict === "string" && STEP_VERDICTS.includes(r.verdict) ? (r.verdict as StepResult["verdict"]) : "unchecked";
        const from = typeof r?.from === "number" && Number.isInteger(r.from) && r.from >= 1 ? r.from : undefined;
        return verdict === "unchecked" ? blank : { line: i + 1, verdict, ...(from !== undefined && { from }) };
      });
    },
  };
}

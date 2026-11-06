/**
 * Incremental extractor for one string field of a JSON document that arrives in arbitrary chunks.
 *
 * `push(chunk)` returns the newly decoded text of the string found at `path` (object keys from the root), if
 * any. Chunks may be split anywhere: inside a key, an escape sequence, a \uXXXX escape or between the two
 * halves of a surrogate pair. Strings and containers elsewhere are tracked only so that braces, quotes and
 * look-alike keys inside them are never mistaken for structure. Only the first match is captured.
 *
 * The output is display-only. Whatever is extracted here is never trusted: the complete reply is parsed and
 * validated separately once the stream ends.
 */
export interface StringFieldExtractor {
  push(chunk: string): string;
  /** True once the closing quote of the field has been seen. */
  readonly complete: boolean;
}

type Frame = { kind: "obj"; key: string | null; expectKey: boolean } | { kind: "arr" };

const SIMPLE: Record<string, string> = { n: "\n", t: "\t", r: "\r", b: "\b", f: "\f", '"': '"', "\\": "\\", "/": "/" };

export function createStringFieldExtractor(path: readonly string[]): StringFieldExtractor {
  const stack: Frame[] = [];
  let inString = false;
  let role: "key" | "value" = "value";
  let capturing = false;
  let captured = false;
  let complete = false;
  let keyBuf = "";
  let escape = false;
  let hex: string | null = null;
  // A high surrogate waits for its pair so a returned piece never ends inside a code point.
  let heldHigh = "";

  const matches = (): boolean =>
    !captured && stack.length === path.length && stack.every((f, i) => f.kind === "obj" && f.key === path[i]);

  const top = (): Frame | undefined => stack[stack.length - 1];

  function emitUnit(unit: string, out: string[]): void {
    const code = unit.charCodeAt(0);
    if (heldHigh !== "") {
      if (code >= 0xdc00 && code <= 0xdfff) {
        out.push(heldHigh + unit);
        heldHigh = "";
        return;
      }
      out.push("�"); // lone high surrogate
      heldHigh = "";
    }
    if (code >= 0xd800 && code <= 0xdbff) heldHigh = unit;
    else if (code >= 0xdc00 && code <= 0xdfff) out.push("�");
    else out.push(unit);
  }

  /** A decoded character of the string being read goes to the output or to the key buffer. */
  function accept(unit: string, out: string[]): void {
    if (capturing) emitUnit(unit, out);
    else if (role === "key") keyBuf += unit;
  }

  function stepInString(c: string, out: string[]): void {
    if (hex !== null) {
      hex += c;
      if (hex.length === 4) {
        const n = /^[0-9a-fA-F]{4}$/.test(hex) ? Number.parseInt(hex, 16) : Number.NaN;
        hex = null;
        accept(Number.isNaN(n) ? "�" : String.fromCharCode(n), out);
      }
      return;
    }
    if (escape) {
      escape = false;
      if (c === "u") hex = "";
      else accept(SIMPLE[c] ?? c, out);
      return;
    }
    if (c === "\\") {
      escape = true;
      return;
    }
    if (c !== '"') {
      accept(c, out);
      return;
    }
    inString = false;
    if (capturing) {
      if (heldHigh !== "") {
        out.push("�");
        heldHigh = "";
      }
      capturing = false;
      captured = true;
      complete = true;
    } else if (role === "key") {
      const t = top();
      if (t?.kind === "obj") t.key = keyBuf;
    }
  }

  function step(c: string, out: string[]): void {
    if (inString) {
      stepInString(c, out);
      return;
    }
    const t = top();
    switch (c) {
      case '"':
        inString = true;
        if (t?.kind === "obj" && t.expectKey) {
          role = "key";
          keyBuf = "";
          capturing = false;
        } else {
          role = "value";
          capturing = matches();
        }
        return;
      case "{":
        stack.push({ kind: "obj", key: null, expectKey: true });
        return;
      case "[":
        stack.push({ kind: "arr" });
        return;
      case "}":
      case "]":
        stack.pop();
        return;
      case ":":
        if (t?.kind === "obj") t.expectKey = false;
        return;
      case ",":
        if (t?.kind === "obj") {
          t.expectKey = true;
          t.key = null;
        }
        return;
      default:
        return;
    }
  }

  return {
    push(chunk) {
      const out: string[] = [];
      for (let i = 0; i < chunk.length; i++) step(chunk[i] as string, out);
      return out.join("");
    },
    get complete() {
      return complete;
    },
  };
}

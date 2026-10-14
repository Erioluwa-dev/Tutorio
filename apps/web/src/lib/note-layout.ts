import type { VisualSpec } from "@tutorio/core";

export interface LayoutBox {
  x: number;
  y: number;
  w: number;
  h: number;
  lines: string[];
}
export interface LayoutArrow {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}
export interface Layout {
  width: number;
  height: number;
  boxes: LayoutBox[];
  arrows: LayoutArrow[];
}

const PAD = 12;
const CHAR_W = 7;
const LINE_H = 16;
const BOX_PAD = 8;
const WRAP = 26;

/** Greedy word wrap; a word longer than the limit is split so no line overflows its box. */
export function wrapLines(text: string, max: number = WRAP): string[] {
  const lines: string[] = [];
  let line = "";
  for (const raw of text.split(/\s+/).filter((w) => w !== "")) {
    let word = raw;
    while (word.length > max) {
      if (line !== "") {
        lines.push(line);
        line = "";
      }
      lines.push(word.slice(0, max));
      word = word.slice(max);
    }
    if (line === "") line = word;
    else if (line.length + 1 + word.length <= max) line += ` ${word}`;
    else {
      lines.push(line);
      line = word;
    }
  }
  if (line !== "") lines.push(line);
  return lines.length === 0 ? [""] : lines;
}

interface Measured {
  lines: string[][];
  w: number;
  h: number;
}

/** One size for every box in a diagram keeps rows and columns aligned. */
function measure(texts: readonly string[][], max: number = WRAP): Measured {
  const lines = texts.map((parts) => parts.flatMap((p) => wrapLines(p, max)));
  const widest = Math.max(1, ...lines.flat().map((l) => l.length));
  const tallest = Math.max(1, ...lines.map((l) => l.length));
  return { lines, w: widest * CHAR_W + BOX_PAD * 2, h: tallest * LINE_H + BOX_PAD * 2 };
}

export function layoutFlow(spec: Extract<VisualSpec, { kind: "flow" }>): Layout {
  const m = measure(spec.nodes.map((n) => [n.label]));
  const index = new Map(spec.nodes.map((n, i) => [n.id, i]));
  const layer = spec.nodes.map(() => 0);
  // Longest-path layering; the pass limit stops a cycle from looping forever.
  for (let pass = 0; pass < spec.nodes.length; pass++) {
    for (const e of spec.edges) {
      const from = index.get(e.from);
      const to = index.get(e.to);
      if (from === undefined || to === undefined || from === to) continue;
      const next = (layer[from] ?? 0) + 1;
      if (next < spec.nodes.length && next > (layer[to] ?? 0)) layer[to] = next;
    }
  }
  const rowInLayer = new Map<number, number>();
  const gapX = 56;
  const gapY = 24;
  const boxes: LayoutBox[] = spec.nodes.map((_, i) => {
    const l = layer[i] ?? 0;
    const row = rowInLayer.get(l) ?? 0;
    rowInLayer.set(l, row + 1);
    return { x: PAD + l * (m.w + gapX), y: PAD + row * (m.h + gapY), w: m.w, h: m.h, lines: m.lines[i] ?? [""] };
  });
  const arrows: LayoutArrow[] = [];
  for (const e of spec.edges) {
    const a = boxes[index.get(e.from) ?? -1];
    const b = boxes[index.get(e.to) ?? -1];
    if (a === undefined || b === undefined) continue;
    const forward = b.x > a.x;
    arrows.push(
      forward
        ? { x1: a.x + a.w, y1: a.y + a.h / 2, x2: b.x, y2: b.y + b.h / 2 }
        : { x1: a.x + a.w / 2, y1: a.y + a.h, x2: b.x + b.w / 2, y2: b.y },
    );
  }
  return bounds(boxes, arrows);
}

export function layoutTimeline(spec: Extract<VisualSpec, { kind: "timeline" }>): Layout {
  const m = measure(spec.steps.map((s) => [s.label, s.detail].filter((t) => t !== "")), 44);
  const gap = 22;
  const boxes: LayoutBox[] = spec.steps.map((_, i) => ({
    x: PAD,
    y: PAD + i * (m.h + gap),
    w: m.w,
    h: m.h,
    lines: m.lines[i] ?? [""],
  }));
  const arrows = boxes.slice(1).map((b, i): LayoutArrow => {
    const a = boxes[i];
    return { x1: PAD + m.w / 2, y1: (a?.y ?? 0) + m.h, x2: PAD + m.w / 2, y2: b.y };
  });
  return bounds(boxes, arrows);
}

/** Snapshots run left to right; each stack grows upward from a shared floor. */
export function layoutCallStack(spec: Extract<VisualSpec, { kind: "call-stack" }>): Layout {
  const texts = spec.snapshots.flatMap((s) => s.stack.map((f) => [f.returned === null ? f.call : `${f.call} → ${f.returned}`]));
  const m = measure(texts);
  const tallestStack = Math.max(1, ...spec.snapshots.map((s) => s.stack.length));
  const gapX = 28;
  const gapY = 8;
  const floor = PAD + tallestStack * (m.h + gapY);
  const boxes: LayoutBox[] = [];
  let k = 0;
  spec.snapshots.forEach((snap, col) => {
    snap.stack.forEach((_, depth) => {
      boxes.push({
        x: PAD + col * (m.w + gapX),
        y: floor - (depth + 1) * (m.h + gapY),
        w: m.w,
        h: m.h,
        lines: m.lines[k] ?? [""],
      });
      k++;
    });
  });
  return bounds(boxes, []);
}

/** Leaves take consecutive slots; each parent sits centred over its children. */
export function layoutTree(spec: Extract<VisualSpec, { kind: "recursion-tree" }>): Layout {
  const m = measure(spec.nodes.map((n) => [n.call, n.returned === null ? "" : `→ ${n.returned}`].filter((t) => t !== "")), 18);
  const children = new Map<string | null, string[]>();
  for (const n of spec.nodes) children.set(n.parentId, [...(children.get(n.parentId) ?? []), n.id]);
  const order = new Map(spec.nodes.map((n, i) => [n.id, i]));
  const depthOf = new Map<string, number>();
  const centre = new Map<string, number>();
  let nextLeaf = 0;
  const gapX = 20;
  const gapY = 36;
  const place = (id: string, depth: number): void => {
    depthOf.set(id, depth);
    const kids = children.get(id) ?? [];
    if (kids.length === 0) {
      centre.set(id, nextLeaf++);
      return;
    }
    for (const k of kids) place(k, depth + 1);
    const first = centre.get(kids[0] ?? id) ?? 0;
    const last = centre.get(kids[kids.length - 1] ?? id) ?? 0;
    centre.set(id, (first + last) / 2);
  };
  for (const root of children.get(null) ?? []) place(root, 0);

  const boxes: LayoutBox[] = [];
  const boxOf = new Map<string, LayoutBox>();
  for (const n of spec.nodes) {
    const box: LayoutBox = {
      x: PAD + (centre.get(n.id) ?? 0) * (m.w + gapX),
      y: PAD + (depthOf.get(n.id) ?? 0) * (m.h + gapY),
      w: m.w,
      h: m.h,
      lines: m.lines[order.get(n.id) ?? 0] ?? [""],
    };
    boxes.push(box);
    boxOf.set(n.id, box);
  }
  const arrows: LayoutArrow[] = [];
  for (const n of spec.nodes) {
    const p = n.parentId === null ? undefined : boxOf.get(n.parentId);
    const c = boxOf.get(n.id);
    if (p !== undefined && c !== undefined) arrows.push({ x1: p.x + p.w / 2, y1: p.y + p.h, x2: c.x + c.w / 2, y2: c.y });
  }
  return bounds(boxes, arrows);
}

function bounds(boxes: LayoutBox[], arrows: LayoutArrow[]): Layout {
  return {
    width: Math.max(1, ...boxes.map((b) => b.x + b.w)) + PAD,
    height: Math.max(1, ...boxes.map((b) => b.y + b.h)) + PAD,
    boxes,
    arrows,
  };
}

export const LAYOUT_METRICS = { lineHeight: LINE_H, boxPad: BOX_PAD, charWidth: CHAR_W } as const;

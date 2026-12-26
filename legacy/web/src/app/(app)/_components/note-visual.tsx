import { useId } from "react";
import { VisualSpecSchema, type VisualSpec } from "@tutorio/core";
import {
  LAYOUT_METRICS,
  layoutCallStack,
  layoutFlow,
  layoutTimeline,
  layoutTree,
  type Layout,
} from "@/lib/note-layout";

const HIDDEN: React.CSSProperties = {
  position: "absolute",
  width: 1,
  height: 1,
  overflow: "hidden",
  clip: "rect(0 0 0 0)",
  whiteSpace: "nowrap",
};

/** The same content as the drawing, as text, for screen readers and for export. */
export function visualTextLines(spec: VisualSpec): string[] {
  switch (spec.kind) {
    case "flow": {
      const label = new Map(spec.nodes.map((n) => [n.id, n.label]));
      return spec.edges.map((e) => `${label.get(e.from) ?? e.from} to ${label.get(e.to) ?? e.to}${e.label === undefined ? "" : ` (${e.label})`}`);
    }
    case "timeline":
      return spec.steps.map((s, i) => `Step ${String(i + 1)}: ${s.label}${s.detail === "" ? "" : `. ${s.detail}`}`);
    case "call-stack":
      return spec.snapshots.map(
        (s, i) =>
          `Stack ${String(i + 1)}: ${s.stack.map((f) => (f.returned === null ? f.call : `${f.call} returns ${f.returned}`)).join(", then ")}`,
      );
    case "recursion-tree":
      return spec.nodes.map((n) => `${n.call}${n.returned === null ? "" : ` returns ${n.returned}`}`);
    case "table":
      return spec.rows.map((r) => spec.columns.map((c, i) => `${c}: ${r[i] ?? ""}`).join("; "));
  }
}

function Drawing({ layout, id }: { layout: Layout; id: string }) {
  const { lineHeight, boxPad } = LAYOUT_METRICS;
  return (
    <>
      <defs>
        <marker id={`${id}-arrow`} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
          <path d="M 0 0 L 10 5 L 0 10 z" fill="var(--lp-ink-soft, #57534a)" />
        </marker>
      </defs>
      {layout.arrows.map((a, i) => (
        <line
          key={i}
          x1={a.x1}
          y1={a.y1}
          x2={a.x2}
          y2={a.y2}
          stroke="var(--lp-ink-soft, #57534a)"
          strokeWidth={1.5}
          markerEnd={`url(#${id}-arrow)`}
        />
      ))}
      {layout.boxes.map((b, i) => (
        <g key={i}>
          <rect x={b.x} y={b.y} width={b.w} height={b.h} rx={8} fill="var(--lp-card, #fff)" stroke="var(--lp-ink, #16130d)" strokeWidth={1.5} />
          {b.lines.map((line, j) => (
            <text
              key={j}
              x={b.x + b.w / 2}
              y={b.y + boxPad + lineHeight * (j + 0.75)}
              textAnchor="middle"
              fontSize={13}
              fill="var(--lp-ink, #16130d)"
              fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
            >
              {line}
            </text>
          ))}
        </g>
      ))}
    </>
  );
}

/** Deterministic SVG for a validated spec. Server-rendered, no client JS, and every string goes through React text nodes. */
export function NoteVisual({ spec }: { spec: VisualSpec }) {
  const id = useId().replace(/:/g, "");
  const parsed = VisualSpecSchema.safeParse(spec);
  if (!parsed.success) return null;
  const v = parsed.data;
  const lines = visualTextLines(v);

  if (v.kind === "table") {
    return (
      <figure className="note-visual">
        <figcaption>{v.title}</figcaption>
        <table>
          <thead>
            <tr>
              {v.columns.map((c, i) => (
                <th key={i} scope="col">
                  {c}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {v.rows.map((row, i) => (
              <tr key={i}>
                {v.columns.map((_, j) => (
                  <td key={j}>{row[j] ?? ""}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </figure>
    );
  }

  const layout =
    v.kind === "flow" ? layoutFlow(v) : v.kind === "timeline" ? layoutTimeline(v) : v.kind === "call-stack" ? layoutCallStack(v) : layoutTree(v);
  return (
    <figure className="note-visual">
      <figcaption>{v.title}</figcaption>
      <svg
        role="img"
        aria-labelledby={`${id}-title`}
        aria-describedby={`${id}-desc`}
        viewBox={`0 0 ${String(layout.width)} ${String(layout.height)}`}
        width="100%"
        style={{ maxWidth: layout.width }}
      >
        <title id={`${id}-title`}>{v.title}</title>
        <Drawing layout={layout} id={id} />
      </svg>
      <ol id={`${id}-desc`} style={HIDDEN}>
        {lines.map((line, i) => (
          <li key={i}>{line}</li>
        ))}
      </ol>
    </figure>
  );
}

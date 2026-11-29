import { AI_NOTICE_TEXT, citationLabel, type Citation, type StudyNoteContent, type VisualSpec } from "@tutorio/core";

const cell = (s: string): string => s.replaceAll("|", "\\|");

export function visualTextLines(spec: VisualSpec): string[] {
  switch (spec.kind) {
    case "flow":
      return [
        ...spec.nodes.map((n) => `- ${n.label}`),
        ...spec.edges.map((e) => `- ${e.from} → ${e.to}${e.label === undefined ? "" : `: ${e.label}`}`),
      ];
    case "table":
      return [`| ${spec.columns.map(cell).join(" | ")} |`, ...spec.rows.map((r) => `| ${r.map(cell).join(" | ")} |`)];
    case "timeline":
      return spec.steps.map((s) => `- ${s.label}: ${s.detail}`);
    case "call-stack":
      return spec.snapshots.flatMap((s, i) => [`Step ${String(i + 1)}:`, ...s.stack.map((f) => `  ${f.call}${f.returned === null ? "" : ` → ${f.returned}`}`)]);
    case "recursion-tree":
      return spec.nodes.map((n) => `- ${n.call}${n.returned === null ? "" : ` → ${n.returned}`}`);
  }
}

export function citationLines(citations: readonly Citation[]): string[] {
  if (citations.length === 0) return [];
  return [
    "## Uploaded sources",
    "",
    ...citations.map((c) => {
      const label = citationLabel(c).replace(/[\\*_<>!\[\]`]/g, "\\$&");
      return `- [${String(c.n)}] ${label}`;
    }),
    "",
  ];
}

export function noteMarkdown(conceptName: string, content: StudyNoteContent, visual: VisualSpec | null): string {
  const lines: string[] = [`# ${conceptName} — study notes`, "", content.tldr, ""];
  if (content.keyIdeas.length > 0) {
    lines.push("## Key ideas", "", ...content.keyIdeas.map((s) => `- ${s}`), "");
  }
  if (content.workedExample !== null) {
    lines.push("## Worked example", "", content.workedExample.prompt, "");
    for (const s of content.workedExample.steps) lines.push(`- ${s}`);
    lines.push("", `Answer: ${content.workedExample.answer}`, "");
  }
  if (content.pitfalls.length > 0) {
    lines.push("## Watch out for", "", ...content.pitfalls.map((p) => `- ${p.text}`), "");
  }
  if (content.tryNext !== null) lines.push("## Try next", "", content.tryNext, "");
  if (visual !== null) {
    lines.push(`## Diagram: ${visual.title}`, "", "```", ...visualTextLines(visual), "```", "");
  }
  const e = content.evidence;
  lines.push(
    ...(content.schemaVersion === 2 ? citationLines(content.citations) : []),
    "## How you earned this",
    "",
    `${e.masteryState}: ${String(e.attemptsCounted)} attempts counted (${String(e.correct)} correct, ${String(e.independentCorrect)} independent, ${String(e.transferCorrect)} transfer).`,
    "",
    `Sources: curriculum ${content.sources.curriculumVersion}.`,
    "",
    "---",
    "",
    `_${AI_NOTICE_TEXT}_`,
  );
  return lines.join("\n");
}

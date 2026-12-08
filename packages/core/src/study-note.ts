import { z } from "zod";
import { MASTERY_STATES } from "./mastery";

export const TEACHER_VISUAL_KINDS = ["flow", "table", "timeline"] as const;
export const CODE_VISUAL_KINDS = ["call-stack", "recursion-tree"] as const;

const Label = z.string().trim().min(1).max(60);
const NodeId = z.string().regex(/^[a-z0-9_-]{1,24}$/);

export const FlowVisualSchema = z.object({
  kind: z.literal("flow"),
  title: Label,
  nodes: z.array(z.object({ id: NodeId, label: Label })).min(2).max(8),
  edges: z.array(z.object({ from: NodeId, to: NodeId, label: Label.optional() })).max(12),
});
export const TableVisualSchema = z.object({
  kind: z.literal("table"),
  title: Label,
  columns: z.array(Label).min(2).max(4),
  rows: z.array(z.array(z.string().max(60))).min(1).max(8),
});
export const TimelineVisualSchema = z.object({
  kind: z.literal("timeline"),
  title: Label,
  steps: z.array(z.object({ label: Label, detail: z.string().max(120) })).min(2).max(8),
});
export const CallStackVisualSchema = z.object({
  kind: z.literal("call-stack"),
  title: Label,
  sourceQuestionId: z.string().min(1),
  snapshots: z
    .array(
      z.object({
        stack: z.array(z.object({ call: Label, returned: z.string().max(40).nullable() })).max(12),
      }),
    )
    .min(1)
    .max(16),
});
export const RecursionTreeVisualSchema = z.object({
  kind: z.literal("recursion-tree"),
  title: Label,
  sourceQuestionId: z.string().min(1),
  nodes: z
    .array(
      z.object({
        id: NodeId,
        parentId: NodeId.nullable(),
        call: Label,
        returned: z.string().max(40).nullable(),
      }),
    )
    .min(1)
    .max(31),
});

export const VisualSpecSchema = z.discriminatedUnion("kind", [
  FlowVisualSchema,
  TableVisualSchema,
  TimelineVisualSchema,
  CallStackVisualSchema,
  RecursionTreeVisualSchema,
]);
export type VisualSpec = z.infer<typeof VisualSpecSchema>;

/** Flat, no-nullable shape the Teacher fills in; empty string / array means "not used". */
export const TeacherVisualSchema = z.object({
  kind: z.enum(["none", "flow", "table", "timeline", "call-stack", "recursion-tree"]),
  title: z.string(),
  source_question_id: z.string(),
  nodes: z.array(z.object({ id: z.string(), label: z.string() })),
  edges: z.array(z.object({ from: z.string(), to: z.string(), label: z.string() })),
  columns: z.array(z.string()),
  rows: z.array(z.array(z.string())),
  steps: z.array(z.object({ label: z.string(), detail: z.string() })),
});
export type TeacherVisual = z.infer<typeof TeacherVisualSchema>;

/** Only Teacher-authorable kinds map here; code kinds go through `codeVisualRequest`. */
export function visualFromTeacher(raw: TeacherVisual): VisualSpec | null {
  let candidate: unknown;
  switch (raw.kind) {
    case "flow":
      candidate = {
        kind: "flow",
        title: raw.title,
        nodes: raw.nodes,
        edges: raw.edges.map((e) => ({
          from: e.from,
          to: e.to,
          ...(e.label.trim() === "" ? {} : { label: e.label }),
        })),
      };
      break;
    case "table":
      candidate = { kind: "table", title: raw.title, columns: raw.columns, rows: raw.rows };
      break;
    case "timeline":
      candidate = { kind: "timeline", title: raw.title, steps: raw.steps };
      break;
    default:
      return null;
  }
  const parsed = VisualSpecSchema.safeParse(candidate);
  return parsed.success ? parsed.data : null;
}

export function codeVisualRequest(
  raw: TeacherVisual,
): { kind: "call-stack" | "recursion-tree"; sourceQuestionId: string } | null {
  if (raw.kind !== "call-stack" && raw.kind !== "recursion-tree") return null;
  const sourceQuestionId = raw.source_question_id.trim();
  return sourceQuestionId === "" ? null : { kind: raw.kind, sourceQuestionId };
}

/** Canonical digit runs: "6.0" -> "6", "007" -> "7". */
export function numbersIn(text: string): string[] {
  return (text.match(/\d+(?:\.\d+)?/g) ?? []).map((n) => {
    const v = Number(n);
    return Number.isFinite(v) ? String(v) : n;
  });
}

function visualTexts(v: VisualSpec): string[] {
  switch (v.kind) {
    case "flow":
      return [v.title, ...v.nodes.map((n) => n.label), ...v.edges.map((e) => e.label ?? "")];
    case "table":
      return [v.title, ...v.columns, ...v.rows.flat()];
    case "timeline":
      return [v.title, ...v.steps.flatMap((s) => [s.label, s.detail])];
    default:
      return [];
  }
}

/** Ref integrity and numeric provenance. An empty array means valid. */
export function visualProblems(
  v: VisualSpec,
  ctx: { allowedNumbers: ReadonlySet<string>; knownQuestionIds: ReadonlySet<string> },
): string[] {
  const problems: string[] = [];
  const unique = (ids: readonly string[], what: string): void => {
    if (new Set(ids).size !== ids.length) problems.push(`duplicate ${what} id`);
  };
  switch (v.kind) {
    case "flow": {
      const ids = v.nodes.map((n) => n.id);
      unique(ids, "node");
      const known = new Set(ids);
      for (const e of v.edges) {
        if (!known.has(e.from) || !known.has(e.to)) problems.push(`edge ${e.from}->${e.to} points at a missing node`);
      }
      break;
    }
    case "table":
      for (const [i, row] of v.rows.entries()) {
        if (row.length !== v.columns.length) problems.push(`row ${String(i)} has ${String(row.length)} cells, expected ${String(v.columns.length)}`);
      }
      break;
    case "recursion-tree": {
      const ids = v.nodes.map((n) => n.id);
      unique(ids, "node");
      const byId = new Map(v.nodes.map((n) => [n.id, n]));
      const roots = v.nodes.filter((n) => n.parentId === null);
      if (roots.length !== 1) problems.push("tree must have exactly one root");
      for (const n of v.nodes) {
        if (n.parentId !== null && !byId.has(n.parentId)) problems.push(`node ${n.id} has a missing parent`);
        const seen = new Set<string>();
        let cur: string | null = n.id;
        while (cur !== null) {
          if (seen.has(cur)) {
            problems.push(`cycle at node ${n.id}`);
            break;
          }
          seen.add(cur);
          cur = byId.get(cur)?.parentId ?? null;
        }
      }
      break;
    }
    default:
      break;
  }
  if (v.kind === "call-stack" || v.kind === "recursion-tree") {
    if (!ctx.knownQuestionIds.has(v.sourceQuestionId)) problems.push(`unknown source question ${v.sourceQuestionId}`);
  } else {
    for (const text of visualTexts(v)) {
      for (const n of numbersIn(text)) {
        if (!ctx.allowedNumbers.has(n)) problems.push(`number ${n} does not come from the grounding bundle`);
      }
    }
  }
  return problems;
}

export const NOTE_CAPS = {
  tldr: 400,
  keyIdea: 240,
  keyIdeasMin: 3,
  keyIdeasMax: 5,
  step: 240,
  stepsMax: 6,
  pitfall: 240,
  pitfallsMax: 5,
  tryNext: 300,
} as const;

const StudyNoteBodySchema = z.object({
  tldr: z.string().min(1).max(NOTE_CAPS.tldr),
  keyIdeas: z.array(z.string().min(1).max(NOTE_CAPS.keyIdea)).max(NOTE_CAPS.keyIdeasMax),
  workedExample: z
    .object({
      sourceQuestionId: z.string().nullable(),
      prompt: z.string().min(1),
      answer: z.string().min(1),
      steps: z.array(z.string().min(1).max(NOTE_CAPS.step)).max(NOTE_CAPS.stepsMax),
      verifiedBy: z.enum(["bank", "computed", "model_agreed"]),
    })
    .nullable(),
  pitfalls: z
    .array(z.object({ misconceptionId: z.string().nullable(), text: z.string().min(1).max(NOTE_CAPS.pitfall) }))
    .max(NOTE_CAPS.pitfallsMax),
  tryNext: z.string().min(1).max(NOTE_CAPS.tryNext).nullable(),
  evidence: z.object({
    masteryState: z.enum(MASTERY_STATES),
    attemptsCounted: z.number().int(),
    correct: z.number().int(),
    independentCorrect: z.number().int(),
    transferCorrect: z.number().int(),
    lastAttemptAt: z.string().nullable(),
    activeMisconceptions: z.number().int(),
    asOf: z.string(),
  }),
  sources: z.object({
    curriculumVersion: z.string(),
    questionIds: z.array(z.string()),
    misconceptionIds: z.array(z.string()),
  }),
  fallback: z.boolean(),
});
const PageNumber = z.number().int().positive();
export const CitationSchema = z.object({
  n: z.number().int().positive(),
  uploadId: z.string().min(1),
  fileName: z.string().min(1),
  pageFrom: PageNumber.nullable(),
  pageTo: PageNumber.nullable(),
  passage: z.number().int().positive().optional(),
  // Optional so notes stored before chunk origins existed stay valid. Set only for passages a model wrote about a figure.
  origin: z.enum(["text", "transcribed", "ai_described"]).optional(),
  // Optional for the same reason. Set only on a class drop's notes (CD-007): the day the class was taught, and which
  // picture of it the passage came from (1-based). A class source without `picture` is pasted text.
  classOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  picture: PageNumber.optional(),
}).refine((c) => c.pageFrom === null ? c.pageTo === null : c.pageTo !== null && c.pageTo >= c.pageFrom);

export type Citation = z.infer<typeof CitationSchema>;

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

/** `2026-12-03` as "Thu 3 Dec", read as UTC so the day never shifts with the viewer's time zone. Null when it is not a real date. */
export function shortClassDate(takenOn: string): string | null {
  const date = new Date(`${takenOn}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return null;
  return `${WEEKDAYS[date.getUTCDay()] ?? ""} ${String(date.getUTCDate())} ${MONTHS[date.getUTCMonth()] ?? ""}`;
}

export function citationLabel(citation: Citation): string {
  const { fileName, pageFrom, pageTo, passage } = citation;
  // A figure's description is the model's reading, not the student's own words; the label must say so (D-41).
  const suffix = citation.origin === "ai_described" ? " (described by AI)" : "";
  const day = citation.classOn === undefined ? null : shortClassDate(citation.classOn);
  if (day !== null) return `${day} class, ${citation.picture === undefined ? "pasted notes" : `picture ${String(citation.picture)}`}${suffix}`;
  if (pageFrom === null || pageTo === null) return fileName + ", passage " + String(passage ?? citation.n) + suffix;
  return (pageFrom === pageTo
    ? fileName + ", p. " + String(pageFrom)
    : fileName + ", pp. " + String(pageFrom) + "\u2013" + String(pageTo)) + suffix;
}

export interface ModuleSheetContent {
  title: string;
  sections: { heading: string; points: { text: string; cite: number[] }[] }[];
  selfCheck: string[];
  citations: Citation[];
  fallback: boolean;
}

export const StudyNoteContentSchema = z.discriminatedUnion("schemaVersion", [
  StudyNoteBodySchema.extend({ schemaVersion: z.literal(1) }),
  StudyNoteBodySchema.extend({ schemaVersion: z.literal(2), citations: z.array(CitationSchema).max(6) }),
]);
export type StudyNoteContent = z.infer<typeof StudyNoteContentSchema>;

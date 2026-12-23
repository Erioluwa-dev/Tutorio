import { describe, expect, test } from "bun:test";
import {
  CitationSchema,
  citationLabel,
  codeVisualRequest,
  NOTE_CAPS,
  numbersIn,
  StudyNoteContentSchema,
  visualFromTeacher,
  visualProblems,
  VisualSpecSchema,
  type TeacherVisual,
  type VisualSpec,
} from "./study-note";

const empty: TeacherVisual = {
  kind: "none",
  title: "",
  source_question_id: "",
  nodes: [],
  edges: [],
  columns: [],
  rows: [],
  steps: [],
};
const ctx = { allowedNumbers: new Set(["1", "2"]), knownQuestionIds: new Set(["q1"]) };

describe("visualFromTeacher", () => {
  test("maps a flow and drops blank edge labels", () => {
    const v = visualFromTeacher({
      ...empty,
      kind: "flow",
      title: "Unwind",
      nodes: [
        { id: "a", label: "Call" },
        { id: "b", label: "Return" },
      ],
      edges: [{ from: "a", to: "b", label: " " }],
    });
    expect(v?.kind).toBe("flow");
    expect(v?.kind === "flow" && v.edges[0]?.label).toBeUndefined();
  });

  test("maps a table and a timeline", () => {
    expect(visualFromTeacher({ ...empty, kind: "table", title: "T", columns: ["a", "b"], rows: [["1", "2"]] })?.kind).toBe("table");
    const steps = [
      { label: "one", detail: "x" },
      { label: "two", detail: "y" },
    ];
    expect(visualFromTeacher({ ...empty, kind: "timeline", title: "T", steps })?.kind).toBe("timeline");
  });

  test("none, code kinds and over-cap specs map to null", () => {
    expect(visualFromTeacher(empty)).toBeNull();
    expect(visualFromTeacher({ ...empty, kind: "call-stack", source_question_id: "q1" })).toBeNull();
    const nodes = Array.from({ length: 9 }, (_, i) => ({ id: `n${String(i)}`, label: "x" }));
    expect(visualFromTeacher({ ...empty, kind: "flow", title: "T", nodes })).toBeNull();
    expect(visualFromTeacher({ ...empty, kind: "flow", title: "x".repeat(61), nodes: nodes.slice(0, 2) })).toBeNull();
  });
});

describe("codeVisualRequest", () => {
  test("returns the request for code kinds with a source id only", () => {
    expect(codeVisualRequest({ ...empty, kind: "call-stack", source_question_id: " q1 " })).toEqual({
      kind: "call-stack",
      sourceQuestionId: "q1",
    });
    expect(codeVisualRequest({ ...empty, kind: "recursion-tree" })).toBeNull();
    expect(codeVisualRequest({ ...empty, kind: "flow", source_question_id: "q1" })).toBeNull();
  });
});

describe("numbersIn", () => {
  test("canonicalises digit runs", () => {
    expect(numbersIn("f(3) = 6.0 and 007")).toEqual(["3", "6", "7"]);
  });
});

describe("visualProblems", () => {
  const flow = (edge: { from: string; to: string }): VisualSpec =>
    VisualSpecSchema.parse({
      kind: "flow",
      title: "Flow 1",
      nodes: [
        { id: "a", label: "Step 2" },
        { id: "b", label: "Step" },
      ],
      edges: [edge],
    });

  test("accepts a consistent flow with bundled numbers", () => {
    expect(visualProblems(flow({ from: "a", to: "b" }), ctx)).toEqual([]);
  });

  test("rejects a dangling edge", () => {
    expect(visualProblems(flow({ from: "a", to: "zz" }), ctx)).toHaveLength(1);
  });

  test("rejects a Teacher label with an unbundled number", () => {
    const v = VisualSpecSchema.parse({
      kind: "timeline",
      title: "T",
      steps: [
        { label: "f(5) = 120", detail: "" },
        { label: "two", detail: "" },
      ],
    });
    expect(visualProblems(v, ctx).length).toBeGreaterThan(0);
  });

  test("rejects a ragged table row", () => {
    const v = VisualSpecSchema.parse({ kind: "table", title: "T", columns: ["a", "b"], rows: [["1"]] });
    expect(visualProblems(v, ctx)).toHaveLength(1);
  });

  const tree = (nodes: unknown): VisualSpec =>
    VisualSpecSchema.parse({ kind: "recursion-tree", title: "T", sourceQuestionId: "q1", nodes });

  test("accepts a single-rooted tree and skips number provenance for code kinds", () => {
    const v = tree([
      { id: "r", parentId: null, call: "f(9)", returned: "9" },
      { id: "c", parentId: "r", call: "f(8)", returned: null },
    ]);
    expect(visualProblems(v, ctx)).toEqual([]);
  });

  test("rejects two roots, a missing parent and a cycle", () => {
    expect(
      visualProblems(
        tree([
          { id: "a", parentId: null, call: "f", returned: null },
          { id: "b", parentId: null, call: "g", returned: null },
        ]),
        ctx,
      ),
    ).toContain("tree must have exactly one root");
    expect(
      visualProblems(
        tree([
          { id: "a", parentId: null, call: "f", returned: null },
          { id: "b", parentId: "nope", call: "g", returned: null },
        ]),
        ctx,
      ).join(),
    ).toContain("missing parent");
    expect(
      visualProblems(
        tree([
          { id: "a", parentId: null, call: "f", returned: null },
          { id: "b", parentId: "c", call: "g", returned: null },
          { id: "c", parentId: "b", call: "h", returned: null },
        ]),
        ctx,
      ).join(),
    ).toContain("cycle");
  });

  test("rejects an unknown source question", () => {
    const v = VisualSpecSchema.parse({
      kind: "call-stack",
      title: "T",
      sourceQuestionId: "other",
      snapshots: [{ stack: [{ call: "f(1)", returned: null }] }],
    });
    expect(visualProblems(v, ctx)).toHaveLength(1);
  });
});

describe("StudyNoteContentSchema", () => {
  const base = {
    schemaVersion: 1,
    tldr: "Short.",
    keyIdeas: ["a", "b", "c"],
    workedExample: null,
    pitfalls: [],
    tryNext: null,
    evidence: {
      masteryState: "DEVELOPING",
      attemptsCounted: 3,
      correct: 2,
      independentCorrect: 1,
      transferCorrect: 0,
      lastAttemptAt: null,
      activeMisconceptions: 0,
      asOf: "2026-10-14T00:00:00.000Z",
    },
    sources: { curriculumVersion: "1", questionIds: [], misconceptionIds: [] },
    fallback: false,
  };

  test("accepts a valid note and enforces caps", () => {
    expect(StudyNoteContentSchema.safeParse(base).success).toBe(true);
    expect(StudyNoteContentSchema.safeParse({ ...base, tldr: "x".repeat(NOTE_CAPS.tldr + 1) }).success).toBe(false);
    expect(StudyNoteContentSchema.safeParse({ ...base, keyIdeas: Array<string>(6).fill("x") }).success).toBe(false);
  });
});

describe("citationLabel for class drops (CD-007)", () => {
  const base = { n: 1, uploadId: "u1", fileName: "IMG_1.jpg", pageFrom: null, pageTo: null, passage: 1 };

  test("names the class and the picture", () => {
    expect(citationLabel({ ...base, classOn: "2026-12-03", picture: 4 })).toBe("Thu 3 Dec class, picture 4");
  });

  test("pasted text has no picture", () => {
    expect(citationLabel({ ...base, classOn: "2026-12-03" })).toBe("Thu 3 Dec class, pasted notes");
  });

  test("a figure described by a model keeps its label", () => {
    expect(citationLabel({ ...base, classOn: "2026-12-03", picture: 2, origin: "ai_described" })).toBe("Thu 3 Dec class, picture 2 (described by AI)");
  });

  test("a citation stored before class drops is unchanged and still valid", () => {
    const old = { n: 1, uploadId: "u1", fileName: "notes.pdf", pageFrom: 2, pageTo: 3 };
    expect(CitationSchema.safeParse(old).success).toBe(true);
    expect(citationLabel(old)).toBe("notes.pdf, pp. 2\u20133");
    expect(CitationSchema.safeParse({ ...old, classOn: "soon" }).success).toBe(false);
  });
});

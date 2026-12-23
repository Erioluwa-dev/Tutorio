import { describe, expect, test } from "bun:test";
import { MAX_EXTRA_TOPICS, MAX_TOPIC_NAME_CHARS, clusterPrompt, computeDrop, validateTopics, type ClusterSchema } from "./analyse";
import type { z } from "zod";

const facts = (over: Partial<Parameters<typeof computeDrop>[0]> = {}): Parameters<typeof computeDrop>[0] => ({
  passageIds: ["a", "b", "c"],
  links: [],
  prerequisites: [],
  mastery: new Map(),
  moduleConceptIds: new Set(["c1", "c2", "c3"]),
  ...over,
});

describe("computeDrop", () => {
  test("counts passages per concept, sorted, and leaves unlinked passages unmatched", () => {
    const out = computeDrop(facts({ links: [{ chunkId: "a", conceptId: "c2" }, { chunkId: "b", conceptId: "c2" }, { chunkId: "b", conceptId: "c1" }] }));
    expect(out.covered).toEqual([{ conceptId: "c1", chunkCount: 1 }, { conceptId: "c2", chunkCount: 2 }]);
    expect(out.unmatched).toEqual(["c"]);
  });

  test("ignores links to passages of other drops and to concepts outside the module", () => {
    const out = computeDrop(facts({ links: [{ chunkId: "zzz", conceptId: "c1" }, { chunkId: "a", conceptId: "other" }] }));
    expect(out.covered).toEqual([]);
    expect(out.unmatched).toEqual(["a", "b", "c"]);
  });

  test("a prerequisite is assumed only when uncovered, in the module and below DEVELOPING", () => {
    const base = { links: [{ chunkId: "a", conceptId: "c3" }], prerequisites: [{ conceptId: "c3", prerequisiteId: "c2" }, { conceptId: "c3", prerequisiteId: "c1" }, { conceptId: "c3", prerequisiteId: "out" }] };
    expect(computeDrop(facts(base)).assumed).toEqual(["c1", "c2"]);
    expect(computeDrop(facts({ ...base, mastery: new Map([["c1", "DEVELOPING" as const], ["c2", "REGRESSED" as const]]) })).assumed).toEqual(["c2"]);
    // Covered in the same drop: not assumed.
    expect(computeDrop(facts({ ...base, links: [...base.links, { chunkId: "b", conceptId: "c2" }] })).assumed).toEqual(["c1"]);
  });

  test("an empty drop covers and assumes nothing", () => {
    expect(computeDrop(facts({ passageIds: [] }))).toEqual({ covered: [], assumed: [], unmatched: [] });
  });
});

type Out = z.output<typeof ClusterSchema>;
const out = (topics: { name: string; description?: string; passages: string[] }[]): Out =>
  ({ result: { topics: topics.map((t) => ({ description: "", ...t })) }, evidence: [], confidence: 0.9, identified_uncertainties: [], recommended_next_action: null });
const labels = new Map([["p1", "id1"], ["p2", "id2"], ["p3", "id3"]]);

describe("validateTopics", () => {
  test("null output gives no topics", () => {
    expect(validateTopics(null, labels)).toEqual([]);
  });

  test("drops unknown labels, topics citing nothing real, blank and duplicate names; a passage joins its first topic", () => {
    const topics = validateTopics(
      out([
        { name: " Graphs\n theory ", description: "  Nodes. ", passages: ["p1", "p9", " p2 "] },
        { name: "graphs theory", passages: ["p3"] },
        { name: "Ghost", passages: ["p9"] },
        { name: "   ", passages: ["p3"] },
        { name: "Trees", passages: ["p1", "p3"] },
      ]),
      labels,
    );
    expect(topics).toEqual([
      { name: "Graphs theory", description: "Nodes.", chunkIds: ["id1", "id2"] },
      { name: "Trees", description: "", chunkIds: ["id3"] },
    ]);
  });

  test("caps the number of topics and the length of names", () => {
    const many = Array.from({ length: MAX_EXTRA_TOPICS + 3 }, (_, i) => ({ name: `T${String(i)}`, passages: ["p1"] }));
    // Only the first topic can hold p1, so give each its own label.
    const wide = new Map(many.map((_, i) => [`q${String(i)}`, `id${String(i)}`] as const));
    const capped = validateTopics(out(many.map((t, i) => ({ ...t, passages: [`q${String(i)}`] }))), wide);
    expect(capped).toHaveLength(MAX_EXTRA_TOPICS);
    expect(validateTopics(out([{ name: "x".repeat(500), passages: ["p1"] }]), labels)[0]?.name).toHaveLength(MAX_TOPIC_NAME_CHARS);
  });
});

describe("clusterPrompt", () => {
  test("labels passages p1.. and never shows database ids; extra passages are not sent", () => {
    const input = clusterPrompt(Array.from({ length: 60 }, (_, i) => ({ id: `db-${String(i)}`, text: `text ${String(i)}` })));
    expect(input.labels.size).toBe(40);
    expect(input.labels.get("p1")).toBe("db-0");
    expect(input.prompt.user).not.toContain("db-");
  });
});

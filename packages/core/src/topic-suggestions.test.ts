import { describe, expect, test } from "bun:test";
import { DOMAIN_HINTS, suggestSupportedTopics, TOPIC_EXAMPLES } from "./topic-suggestions";

describe("suggestSupportedTopics", () => {
  test("the closest supported topic comes first", () => {
    expect(suggestSupportedTopics("quadratic formula proofs")[0]).toBe("quadratic equations");
    expect(suggestSupportedTopics("sorting a list")[0]).toBe("sorting algorithms");
    expect(suggestSupportedTopics("Newton's laws")[0]).toBe("Newton's second law");
  });

  test("a domain hint narrows the pool to that domain", () => {
    const out = suggestSupportedTopics("medieval history", "chemistry");
    expect(out).toHaveLength(3);
    for (const t of out) expect(TOPIC_EXAMPLES.chemistry).toContain(t);
  });

  test("with no overlap and no hint it spreads across domains", () => {
    const out = suggestSupportedTopics("medieval history");
    expect(out).toHaveLength(3);
    expect(new Set(out).size).toBe(3);
    expect(out.every((t) => DOMAIN_HINTS.some((d) => TOPIC_EXAMPLES[d].includes(t)))).toBe(true);
  });

  test("honours the limit and never returns an empty list", () => {
    expect(suggestSupportedTopics("", null, 2)).toHaveLength(2);
    expect(suggestSupportedTopics("???", "math", 5)).toHaveLength(5);
  });
});

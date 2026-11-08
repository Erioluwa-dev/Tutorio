/**
 * Course generation covers programming, maths, physics and chemistry (G-002). When a request is refused, the
 * student is shown the nearest topics that are supported, chosen by the words they typed and the domain they said
 * they meant. Purely a UI aid: it never decides whether a topic is accepted.
 */
export const DOMAIN_HINTS = ["programming", "math", "physics", "chemistry"] as const;
export type DomainHint = (typeof DOMAIN_HINTS)[number];

export const DOMAIN_HINT_LABELS: Record<DomainHint, string> = {
  programming: "Programming",
  math: "Maths",
  physics: "Physics",
  chemistry: "Chemistry",
};

export const TOPIC_EXAMPLES: Record<DomainHint, readonly string[]> = {
  programming: ["recursion", "loops and conditionals", "sorting algorithms", "Python functions", "binary search"],
  math: ["solving linear equations", "quadratic equations", "derivatives", "fractions and percentages", "systems of equations"],
  physics: ["Newton's second law", "kinetic and potential energy", "electric circuits", "projectile motion", "speed and acceleration"],
  chemistry: ["balancing chemical equations", "the mole", "acids and bases", "atomic structure", "reaction rates"],
};

const STOP = new Set(["the", "and", "of", "to", "in", "a", "an", "for", "on", "with", "how", "what", "is", "are", "about", "learn", "intro", "introduction"]);

function tokens(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((t) => t.length > 1 && !STOP.has(t))
    .map((t) => (t.length > 4 && t.endsWith("s") ? t.slice(0, -1) : t));
}

/** Up to `limit` supported topic examples, closest first. Always returns something to try. */
export function suggestSupportedTopics(topic: string, hint: DomainHint | null = null, limit = 3): string[] {
  const wanted = new Set(tokens(topic));
  const pool = (hint === null ? DOMAIN_HINTS : [hint]).flatMap((d) => TOPIC_EXAMPLES[d].map((example) => ({ example, domain: d })));
  const scored = pool.map((p, order) => ({
    ...p,
    order,
    score: tokens(p.example).filter((t) => wanted.has(t)).length,
  }));
  scored.sort((a, b) => b.score - a.score || a.order - b.order);
  if (hint !== null || (scored[0]?.score ?? 0) > 0) return scored.slice(0, limit).map((s) => s.example);
  // Nothing in common and no hint: one from each of the first domains reads better than five from one.
  return DOMAIN_HINTS.slice(0, limit).map((d) => TOPIC_EXAMPLES[d][0] ?? "");
}

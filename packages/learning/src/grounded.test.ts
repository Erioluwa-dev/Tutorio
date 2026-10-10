import { describe, expect, test } from "bun:test";
import type { FactCard } from "@tutorio/core";
import { user, type Db } from "@tutorio/db";
import { createTestDb } from "@tutorio/db/testing";
import type { Env, Scope } from "./env";
import { groundedQuestions } from "./grounded";
import { agentOutput, createFakeGateway } from "./test-support";

const cards: FactCard[] = [
  { id: "bio-1", syllabus_code: "BIO-3.1", subject: "biology", version: "1", text: "Photosynthesis takes place in the chloroplasts, which contain chlorophyll." },
  { id: "bio-2", syllabus_code: "BIO-3.1", subject: "biology", version: "1", text: "Plants take in carbon dioxide through the stomata on the underside of the leaf." },
];

const question = (extra: Record<string, unknown> = {}) => ({
  card_id: "bio-1",
  span: "takes place in the chloroplasts",
  prompt: "Where does photosynthesis take place in a plant cell?",
  options: [
    { id: "a", text: "Chloroplasts" },
    { id: "b", text: "Mitochondria" },
    { id: "c", text: "Nucleus" },
  ],
  answer: "a",
  hints: ["Think about the green pigment.", "Which organelle holds chlorophyll?", "Look for the organelle named after green."],
  difficulty: 2,
  ...extra,
});

const stomata = question({
  card_id: "bio-2",
  span: "through the stomata on the underside",
  prompt: "Through which structures does a leaf take in carbon dioxide?",
  options: [
    { id: "a", text: "Roots" },
    { id: "b", text: "Stomata" },
    { id: "c", text: "Veins" },
  ],
  answer: "b",
});

const verdict = (number: number, v: "entailed" | "contradicted" | "not_stated", quote = "") => ({ number, verdict: v, quote });
const written = (...questions: unknown[]) => ({ out: agentOutput({ questions }) });
const judged = (...judgments: unknown[]) => ({ out: agentOutput({ judgments }) });

async function harness() {
  const db: Db = await createTestDb();
  await db.insert(user).values({ id: "alice", name: "alice", email: "alice@example.com" });
  const fake = createFakeGateway();
  let n = 0;
  const env: Env = {
    db,
    gateway: fake.gateway,
    now: () => new Date("2026-01-01T00:00:00Z"),
    newId: () => `id-${String((n += 1))}`,
    maxLlmCalls: 100,
    runs: undefined,
    defaultSlug: undefined,
    curriculum: () => Promise.resolve(null),
    forgetCurriculum: () => undefined,
    codeRunner: null,
    onGenerationStats: undefined,
  };
  const scope: Scope = { userId: "alice", sessionId: null, budgetExceeded: false };
  return { fake, env, scope };
}

const ctx = { subject: "biology", level: "beginner" };

describe("groundedQuestions", () => {
  test("a question the judge entails, quoting the card, is kept and stamped grounded", async () => {
    const h = await harness();
    h.fake.script("fact_examiner", written(question(), stomata));
    h.fake.script("entailment_judge", judged(verdict(1, "entailed", "takes place in the chloroplasts"), verdict(2, "entailed", "through the stomata on the underside")));
    const batch = await groundedQuestions(h.env, h.scope, ctx, cards);
    expect(batch.kept).toHaveLength(2);
    expect(batch.review).toEqual([]);
    expect(batch.kept.every((k) => k.draft.verification_tier === "grounded")).toBe(true);
    expect(batch.kept[0]?.card_id).toBe("bio-1");
  });

  test("the judge sees the card and the claimed answer but not the writer's span", async () => {
    const h = await harness();
    h.fake.script("fact_examiner", written(question()));
    h.fake.script("entailment_judge", judged(verdict(1, "entailed", "takes place in the chloroplasts")));
    await groundedQuestions(h.env, h.scope, ctx, cards);
    const call = h.fake.callsFor("entailment_judge")[0];
    expect(call?.tier).toBe("verifier");
    expect(call?.user).toContain("Claimed answer: Chloroplasts");
    expect(call?.user).toContain("chlorophyll");
    expect(call?.user).not.toContain("span");
  });

  test("a span that is not on the card, or a card that does not exist, is rejected before any judging", async () => {
    const h = await harness();
    h.fake.script("fact_examiner", written(question({ span: "occurs in the mitochondria of the cell" }), question({ card_id: "bio-9", prompt: "Another?" })));
    const batch = await groundedQuestions(h.env, h.scope, ctx, cards);
    expect(batch.kept).toEqual([]);
    expect(batch.rejected).toBe(2);
    expect(h.fake.callsFor("entailment_judge")).toHaveLength(0);
  });

  test("not stated, contradicted, a missing judgment, or a quote not on the card all go to the teacher queue", async () => {
    const h = await harness();
    const q = (n: number) => question({ prompt: `Variant ${String(n)}: where does photosynthesis take place?` });
    h.fake.script("fact_examiner", written(q(1), q(2), q(3), q(4)));
    h.fake.script("entailment_judge", judged(verdict(1, "not_stated"), verdict(2, "contradicted"), verdict(4, "entailed", "makes sugar in the roots at night")));
    const batch = await groundedQuestions(h.env, h.scope, ctx, cards);
    expect(batch.kept).toEqual([]);
    expect(batch.review.map((r) => r.reason)).toEqual(["not_stated", "contradicted", "no_judgment", "quote_not_in_card"]);
  });

  test("hints that name the answer are removed, and repeated prompts are dropped", async () => {
    const h = await harness();
    const leaky = question({ hints: ["The answer is Chloroplasts.", "Think about the green pigment."] });
    h.fake.script("fact_examiner", written(leaky, question()));
    h.fake.script("entailment_judge", judged(verdict(1, "entailed", "takes place in the chloroplasts")));
    const batch = await groundedQuestions(h.env, h.scope, ctx, cards);
    expect(batch.kept).toHaveLength(1);
    expect(batch.kept[0]?.draft.hints).toEqual(["Think about the green pigment."]);
    expect(batch.rejected).toBe(1);
  });

  test("when the writer or the judge is unavailable nothing reaches students", async () => {
    const down = await harness();
    expect((await groundedQuestions(down.env, down.scope, ctx, cards)).kept).toEqual([]);

    const noJudge = await harness();
    noJudge.fake.script("fact_examiner", written(question()));
    const batch = await groundedQuestions(noJudge.env, noJudge.scope, ctx, cards);
    expect(batch.kept).toEqual([]);
    expect(batch.review.map((r) => r.reason)).toEqual(["no_judgment"]);
  });
});

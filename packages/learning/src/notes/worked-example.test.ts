import { describe, expect, test } from "bun:test";
import { user, type Db } from "@tutorio/db";
import { createTestDb } from "@tutorio/db/testing";
import { agentOutput, createFakeGateway } from "../test-support";
import type { CodeRunner } from "../sandbox";
import type { Env } from "../env";
import type { NotesBundle } from "./bundle";
import { workedExample } from "./worked-example";

const NOW = new Date("2026-01-01T00:00:00Z");

function bundleWith(examples: NotesBundle["examples"]): NotesBundle {
  return {
    concept: { id: "c", curriculum_id: "cur", name: "C", description: "Desc.", prerequisite_concept_ids: [], difficulty: 1 },
    curriculumVersion: "1",
    prerequisites: [],
    misconceptions: [],
    examples,
    knownQuestionIds: examples.map((e) => e.id),
    allowedNumbers: [],
    masteryState: "DEVELOPING",
  };
}

async function setup(codeRunner: CodeRunner | null = null) {
  const db: Db = await createTestDb();
  await db.insert(user).values({ id: "alice", name: "alice", email: "alice@example.com" });
  const fake = createFakeGateway();
  let n = 0;
  const env: Env = {
    db,
    gateway: fake.gateway,
    now: () => NOW,
    newId: () => `id-${String((n += 1))}`,
    maxLlmCalls: 60,
    runs: undefined,
    defaultSlug: undefined,
    curriculum: () => Promise.resolve(null),
    forgetCurriculum: () => undefined,
    codeRunner,
    onGenerationStats: undefined,
  };
  return { env, fake };
}

const scope = { userId: "alice", sessionId: null as string | null, budgetExceeded: false };
const pool = [{ id: "q1", prompt: "What prints?", answer: "3" }];

describe("worked example", () => {
  test("bank path copies the pool prompt and answer", async () => {
    const { env, fake } = await setup();
    const out = await workedExample(env, scope, bundleWith(pool), {
      source_question_id: "q1",
      worked_example_prompt: "ignored",
      worked_example_answer: "ignored",
      worked_example_steps: ["Step one."],
    });
    expect(out).toMatchObject({ sourceQuestionId: "q1", prompt: "What prints?", answer: "3", verifiedBy: "bank" });
    expect(fake.callsFor("solver")).toHaveLength(0);
  });

  test("invented source id is dropped without any model call", async () => {
    const { env, fake } = await setup();
    const out = await workedExample(env, scope, bundleWith(pool), {
      source_question_id: "nope",
      worked_example_prompt: "Fresh?",
      worked_example_answer: "yes",
      worked_example_steps: [],
    });
    expect(out).toBeNull();
    expect(fake.calls).toHaveLength(0);
  });

  test("fresh example verified by running code needs no Solver", async () => {
    const runner: CodeRunner = { run: () => Promise.resolve([{ ok: true as const, stdout: "3\n" }]) };
    const { env, fake } = await setup(runner);
    const out = await workedExample(env, scope, bundleWith([]), {
      source_question_id: "",
      worked_example_prompt: "What prints?\n```python\nprint(1 + 2)\n```",
      worked_example_answer: "3",
      worked_example_steps: [],
    });
    expect(out).toMatchObject({ sourceQuestionId: null, verifiedBy: "computed" });
    expect(fake.callsFor("solver")).toHaveLength(0);
  });

  test("fresh example falls back to Solver agreement", async () => {
    const { env, fake } = await setup();
    fake.script("solver", { out: agentOutput({ answers: [{ number: 1, answer: "3" }] }) });
    const out = await workedExample(env, scope, bundleWith([]), {
      source_question_id: "",
      worked_example_prompt: "How many?",
      worked_example_answer: "3",
      worked_example_steps: [],
    });
    expect(out).toMatchObject({ verifiedBy: "model_agreed" });
  });

  test("fresh example the Solver contradicts is dropped", async () => {
    const { env, fake } = await setup();
    fake.script("solver", { out: agentOutput({ answers: [{ number: 1, answer: "4" }] }) });
    const out = await workedExample(env, scope, bundleWith([]), {
      source_question_id: "",
      worked_example_prompt: "How many?",
      worked_example_answer: "3",
      worked_example_steps: [],
    });
    expect(out).toBeNull();
  });
});

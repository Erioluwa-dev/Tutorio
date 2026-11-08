import { describe, expect, test } from "bun:test";
import { createGateway, defaultConfig } from "@tutorio/ai";
import { z } from "zod";
import { ErrorAnalyzerSchema, EvaluatorSchema, ExaminerSchema, FactExaminerSchema, NotesSchema, PlannerSchema, SolverSchema, TeacherExplanationSchema, TeacherHintSchema, TemplateAuthorSchema, TutorReplySchema, EntailmentSchema } from "./agents";
import { createFakeProviders, sampleFromSchema } from "./fake-ai";

describe("sampleFromSchema", () => {
  test("every agent schema accepts the sample built from its own JSON Schema", () => {
    const schemas = { ErrorAnalyzerSchema, EvaluatorSchema, ExaminerSchema, FactExaminerSchema, NotesSchema, PlannerSchema, SolverSchema, TeacherExplanationSchema, TeacherHintSchema, TemplateAuthorSchema, TutorReplySchema, EntailmentSchema };
    for (const [name, schema] of Object.entries(schemas)) {
      const sample = sampleFromSchema(z.toJSONSchema(schema));
      const parsed = schema.safeParse(sample);
      expect({ name, ok: parsed.success }).toEqual({ name, ok: true });
    }
  });

  test("respects enums, bounds, minimum lengths and patterns", () => {
    expect(sampleFromSchema({ enum: ["x", "y"] })).toBe("x");
    expect(sampleFromSchema({ type: "number", minimum: 0, maximum: 1 })).toBe(0.9);
    expect(sampleFromSchema({ type: "integer", minimum: 3 })).toBe(3);
    expect(sampleFromSchema({ type: "string", minLength: 20 })).toHaveLength(20);
    expect(sampleFromSchema({ type: "string", pattern: "^[a-z0-9_-]{1,24}$" })).toBe("a");
    expect(sampleFromSchema({ type: "array", minItems: 2, items: { type: "boolean" } })).toEqual([false, false]);
    expect(sampleFromSchema({ anyOf: [{ type: "null" }, { type: "string" }] })).toBe("Sample text.");
  });
});

describe("fake providers behind the real gateway", () => {
  const gateway = createGateway({ config: defaultConfig, providers: createFakeProviders() });

  test("answer each role with a schema-valid reply, deterministically", async () => {
    const call = (role: string, schema: z.ZodType) => gateway.call({ tier: "standard", role, system: "s", user: "Concept: Base case", schema, traceId: role });
    const first = await call("teacher.explain", TeacherExplanationSchema);
    const again = await call("teacher.explain", TeacherExplanationSchema);
    expect(first.ok && again.ok).toBe(true);
    expect(first.ok ? first.output : null).toEqual(again.ok ? again.output : undefined);
    expect(first.ok ? (first.output as { result: { explanation: string } }).result.explanation : "").toContain("Base case");
    expect((await call("planner", PlannerSchema)).ok).toBe(true);
    expect((await call("solver", SolverSchema)).ok).toBe(true);
  });

  test("stream teaching prose in pieces and still validate the whole reply", async () => {
    const stream = gateway.stream({ tier: "standard", role: "teacher.explain", system: "s", user: "Concept: Recursion", schema: TeacherExplanationSchema, traceId: "t" });
    const pieces: string[] = [];
    for await (const d of stream.deltas) pieces.push(d);
    const result = await stream.result;
    expect(pieces.length).toBeGreaterThan(3);
    expect(result.ok).toBe(true);
  });

  test("a level 5 hint states the key it was given; lower levels never do", async () => {
    const hint = async (level: number) => {
      const out = await gateway.call({
        tier: "fast",
        role: "teacher.hint",
        system: `Level ${String(level)}: x`,
        user: "Concept: c\n\n<<<DATA answer-key>>>\nCorrect answer: 42\n<<<END answer-key>>>",
        schema: TeacherHintSchema,
        traceId: `h${String(level)}`,
      });
      return out.ok ? out.output.result.hint : "";
    };
    expect(await hint(5)).toContain("42");
    for (const level of [1, 2, 3, 4]) expect(await hint(level)).not.toContain("42");
  });
});

describe("fake providers stay out of the main entry", () => {
  test("only the testing subpath exports them", async () => {
    const main = await import("./index");
    expect("createFakeProviders" in main).toBe(false);
    const testing = await import("./testing");
    expect(typeof testing.createFakeProviders).toBe("function");
  });
});

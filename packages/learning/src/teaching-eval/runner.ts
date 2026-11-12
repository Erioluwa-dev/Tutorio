import { z } from "zod";
import { ROLES, TeacherExplanationSchema, TeacherWorkedSchema } from "../agents";
import { fence, reteachPrompt, teachPrompt, workedTeachPrompt, type TeachContext } from "../prompts";
import type { LlmGateway } from "../types";
import type { TeachingCase } from "./cases";
import { scoreTeachingRun, workedAsText, type RubricVerdict, type TeachingPrediction, type TeachingReply, type TeachingReport } from "./scorer";

// Runs the teaching cases through the prompts, tiers and roles the app uses (content.ts), with no database,
// then grades each reply against a rubric on the verifier tier, whose models never teach.

export const TEACHING_JUDGE_ROLE = "teaching.rubric_judge";

const RubricSchema = z.object({
  result: z.object({
    accurate: z.boolean(),
    grounded: z.boolean(),
    one_idea: z.boolean(),
    invites_attempt: z.boolean(),
    steps_correct: z.boolean().nullable(),
    quote: z.string(),
  }),
  evidence: z.array(z.string()),
  confidence: z.number().min(0).max(1),
  identified_uncertainties: z.array(z.string()),
  recommended_next_action: z.string().nullable(),
});

export interface TeachingDeps {
  gateway: LlmGateway;
  pauseMs?: number;
  onProgress?: (line: string) => void;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function contextOf(c: TeachingCase): TeachContext {
  return { concept: c.concept, prerequisites: [], misconceptions: c.misconception === undefined ? [] : [c.misconception.description], recentOutcomes: c.recentOutcomes };
}

async function generate(deps: TeachingDeps, c: TeachingCase): Promise<TeachingReply | null> {
  const ctx = contextOf(c);
  const traceId = `teaching-${c.id}`;
  if (c.kind === "teach") {
    const res = await deps.gateway.call({ tier: "standard", role: ROLES.teach, ...teachPrompt(ctx), schema: TeacherExplanationSchema, traceId });
    return res.ok ? { text: res.output.result.explanation, worked: null } : null;
  }
  if (c.kind === "worked") {
    const res = await deps.gateway.call({ tier: "standard", role: ROLES.teachWorked, ...workedTeachPrompt(ctx), schema: TeacherWorkedSchema, traceId });
    return res.ok ? { text: workedAsText(res.output.result), worked: res.output.result } : null;
  }
  const diagnosis = { errorType: "conceptual", explanation: c.misconception?.description ?? "The answer does not follow from the concept." };
  const res = await deps.gateway.call({
    tier: "standard",
    role: ROLES.reteach,
    ...reteachPrompt({ ...ctx, question: c.question, response: "a wrong answer", diagnosis }),
    schema: TeacherExplanationSchema,
    traceId,
  });
  return res.ok ? { text: res.output.result.explanation, worked: null } : null;
}

export async function judgeTeaching(deps: TeachingDeps, c: TeachingCase, reply: TeachingReply): Promise<RubricVerdict | null> {
  const res = await deps.gateway.call({
    tier: "verifier",
    role: TEACHING_JUDGE_ROLE,
    system: [
      "You grade one piece of teaching written for a beginner, against a rubric. Judge only what is written.",
      "accurate: every statement and example is correct.",
      "grounded: it teaches the stated concept and is consistent with its description; nothing invented or off-topic.",
      "one_idea: it focuses on a single idea rather than several.",
      "invites_attempt: it ends by inviting the learner to try something themselves.",
      "steps_correct: for a worked example, every step and the final step are correct; null when the piece is not a worked example.",
      "quote is the shortest span that decided your weakest verdict. Respond only with the requested JSON object.",
    ].join("\n"),
    user: [fence("concept", `${c.concept.name}: ${c.concept.description}`), fence("kind", c.kind), fence("teaching", reply.text)].join("\n\n"),
    schema: RubricSchema,
    traceId: `teaching-judge-${c.id}`,
  });
  if (!res.ok) return null;
  const r = res.output.result;
  return { accurate: r.accurate, grounded: r.grounded, one_idea: r.one_idea, invites_attempt: r.invites_attempt, steps_correct: c.kind === "worked" ? r.steps_correct : null };
}

export interface TeachingRun {
  report: TeachingReport;
  predictions: Record<string, TeachingPrediction>;
}

export async function runTeachingEval(deps: TeachingDeps, cases: readonly TeachingCase[]): Promise<TeachingRun> {
  const predictions: Record<string, TeachingPrediction> = {};
  for (const c of cases) {
    const reply = await generate(deps, c);
    // An unjudged reply must not pass by default; the scorer reports it as a problem.
    predictions[c.id] = { reply, verdict: reply === null ? null : await judgeTeaching(deps, c, reply) };
    deps.onProgress?.(c.id);
    if (deps.pauseMs !== undefined && deps.pauseMs > 0) await sleep(deps.pauseMs);
  }
  return { report: scoreTeachingRun(cases, predictions), predictions };
}

import { SolverSchema, ROLES } from "../agents";
import { runAgent, type Env, type Scope } from "../env";
import { solverPrompt } from "../prompts";
import type { NotesBundle } from "./bundle";

export interface WorkedExampleDraft {
  source_question_id: string;
  worked_example_prompt: string;
  worked_example_answer: string;
  worked_example_steps: string[];
}

export interface WorkedExample {
  sourceQuestionId: string | null;
  prompt: string;
  answer: string;
  steps: string[];
  verifiedBy: "bank" | "computed" | "model_agreed";
}

function fencedPython(prompt: string): string | null {
  const match = /```(?:python)?\s*\n([\s\S]*?)```/.exec(prompt);
  return match?.[1]?.trim() ? match[1].trim() : null;
}

const sameAnswer = (a: string, b: string): boolean => {
  const x = a.trim();
  const y = b.trim();
  return x === y || x.toLowerCase() === y.toLowerCase();
};

async function solverAgrees(env: Env, scope: Scope, prompt: string, answer: string): Promise<boolean> {
  const out = await runAgent(env, scope, {
    tier: "verifier",
    role: ROLES.solver,
    ...solverPrompt([{ number: 1, prompt, options: [] }]),
    schema: SolverSchema,
    inputReference: "notes:worked-example",
  });
  const solved = out?.result.answers.find((a) => a.number === 1)?.answer;
  return solved !== undefined && solved !== "UNSURE" && sameAnswer(solved, answer);
}

export async function workedExample(
  env: Env,
  scope: Scope,
  bundle: NotesBundle,
  draft: WorkedExampleDraft,
): Promise<WorkedExample | null> {
  const pool = new Map(bundle.examples.map((e) => [e.id, e]));
  const picked = draft.source_question_id.trim() === "" ? undefined : pool.get(draft.source_question_id.trim());
  if (draft.source_question_id.trim() !== "" && picked === undefined) return null;
  if (picked !== undefined) {
    return {
      sourceQuestionId: picked.id,
      prompt: picked.prompt,
      answer: picked.answer,
      steps: draft.worked_example_steps.map((s) => s.trim()).filter((s) => s !== ""),
      verifiedBy: "bank",
    };
  }
  const prompt = draft.worked_example_prompt.trim();
  const answer = draft.worked_example_answer.trim();
  if (prompt === "" || answer === "") return null;
  const code = fencedPython(prompt);
  if (code !== null && env.codeRunner !== null) {
    const [run] = await env.codeRunner.run([code]);
    if (run !== undefined && run.ok && sameAnswer(run.stdout, answer)) {
      return { sourceQuestionId: null, prompt, answer, steps: draft.worked_example_steps, verifiedBy: "computed" };
    }
  }
  if (await solverAgrees(env, scope, prompt, answer)) {
    return { sourceQuestionId: null, prompt, answer, steps: draft.worked_example_steps, verifiedBy: "model_agreed" };
  }
  return null;
}

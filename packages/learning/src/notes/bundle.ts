import { numbersIn, type Concept, type Curriculum, type Question } from "@tutorio/core";
import { listStudentMisconceptions } from "@tutorio/db";
import { listExcludedIds, masteryMap, seenQuestions } from "../progress";
import type { Env, Scope } from "../env";

export interface BundleExample {
  id: string;
  prompt: string;
  answer: string;
}
export interface BundleMisconception {
  id: string;
  description: string;
  active: boolean;
}

export interface NotesBundle {
  concept: Concept;
  curriculumVersion: string;
  prerequisites: { name: string; state: string }[];
  misconceptions: BundleMisconception[];
  /** Attempted or machine-verified practice questions only; unseen transfer items never enter the prompt. */
  examples: BundleExample[];
  knownQuestionIds: string[];
  allowedNumbers: string[];
  masteryState: string;
}

const conceptOf = (c: Curriculum, id: string): Concept | null => c.concepts.find((x) => x.id === id) ?? null;

/** Pool entries show what the student saw: options rendered into the prompt, answer as the option text. */
export function exampleView(q: Question): BundleExample {
  if (q.answer_type === "multiple_choice" && q.options !== undefined) {
    const options = q.options.map((o) => `${o.id}) ${o.text}`).join("\n");
    const answer = q.options.find((o) => o.id === q.expected_answer)?.text ?? q.expected_answer ?? "";
    return { id: q.id, prompt: `${q.prompt}\n\nOptions:\n${options}`, answer };
  }
  return { id: q.id, prompt: q.prompt, answer: q.expected_answer ?? "" };
}

export async function notesBundle(env: Env, scope: Scope, curriculum: Curriculum, concept: Concept): Promise<NotesBundle> {
  const states = await masteryMap(env.db, scope.userId);
  const seen = await seenQuestions(env.db, scope.userId);
  const seenIds = new Set(seen.ids);
  const excluded = new Set(await listExcludedIds(env.db));
  const student = await listStudentMisconceptions(env.db, scope.userId);
  const activeIds = new Set(student.filter((m) => m.status === "active").map((m) => m.misconceptionTypeId));

  const examples: BundleExample[] = [];
  for (const q of curriculum.questions) {
    if (!q.concept_ids.includes(concept.id) || q.is_transfer || q.answer_type === "free_text") continue;
    const verified = q.verification_tier !== undefined && q.verification_tier !== "unverified";
    if (!seenIds.has(q.id) || !verified || excluded.has(q.id) || (q.template_id !== undefined && excluded.has(q.template_id))) continue;
    examples.push(exampleView(q));
  }

  const misconceptions: BundleMisconception[] = curriculum.misconceptions
    .filter((m) => m.concept_id === concept.id)
    .map((m) => ({ id: m.id, description: m.description, active: activeIds.has(m.id) }));

  const numberSources = [concept.description, ...examples.flatMap((e) => [e.prompt, e.answer])];
  return {
    concept,
    curriculumVersion: curriculum.version,
    prerequisites: concept.prerequisite_concept_ids.map((id) => ({
      name: conceptOf(curriculum, id)?.name ?? id,
      state: states[id] ?? "UNKNOWN",
    })),
    misconceptions,
    examples,
    knownQuestionIds: curriculum.questions.map((q) => q.id),
    allowedNumbers: [...new Set(numberSources.flatMap((t) => numbersIn(t)))],
    masteryState: states[concept.id] ?? "UNKNOWN",
  };
}

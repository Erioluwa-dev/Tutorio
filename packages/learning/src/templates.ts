import {
  approveTemplate,
  compareRuleFromTemplate,
  draftProblems,
  type Domain,
  instantiate,
  QuestionTemplateSchema,
  type QuestionDraft,
  type QuestionTemplate,
  TemplateError,
} from "@tutorio/core";
import type { TemplateAuthorOutput } from "./agents";

type Authored = TemplateAuthorOutput["result"]["templates"][number];

/** Instances drawn from each approved template; more would only repeat the same kind of problem. */
export const INSTANCES_PER_TEMPLATE = 3;

/** One approved template and the questions drawn from it. Every draft shares the template's solution path. */
export interface TemplateGroup {
  template: QuestionTemplate;
  drafts: QuestionDraft[];
}

export interface TemplateBatch {
  authored: number;
  approved: number;
  groups: TemplateGroup[];
}

/** Rebuilds the core template from the flat shape the model returns; null when it does not even parse. */
export function templateFromAuthored(a: Authored): QuestionTemplate | null {
  const params: Record<string, unknown> = {};
  for (const p of a.params) {
    params[p.name] = {
      type: p.type,
      min: p.min,
      max: p.max,
      ...(p.type === "decimal" && { decimals: p.decimals }),
      ...(p.nonzero && { nonzero: true }),
    };
  }
  const unit = a.answer_unit.trim();
  const parsed = QuestionTemplateSchema.safeParse({
    id: a.id.trim(),
    version: 1,
    kind: a.kind,
    prompt: a.prompt.trim(),
    params,
    derived: a.derived,
    answer: {
      expr: a.answer_expr,
      format: a.answer_format,
      ...(a.answer_format === "decimal" && { decimals: a.answer_decimals }),
      ...(unit !== "" && { unit }),
    },
    distractors: a.distractors,
    rule: { tolerance_rel: Math.max(0, a.tolerance_rel), tolerance_abs: 0 },
  });
  return parsed.success ? parsed.data : null;
}

/** FNV-1a, so a template's seeds are stable across runs and different templates do not share seeds. */
function seedBase(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function draftsFrom(t: QuestionTemplate, a: Authored, misKeys: ReadonlySet<string>, seedOffset: number, domain: Domain): QuestionDraft[] {
  const drafts: QuestionDraft[] = [];
  const seen = new Set<string>();
  const base = seedBase(t.id) + seedOffset;
  // Extra seeds cover instances that repeat a prompt; a template that still yields too few is simply less useful.
  for (let seed = base; drafts.length < INSTANCES_PER_TEMPLATE && seed < base + INSTANCES_PER_TEMPLATE * 5; seed++) {
    let q;
    try {
      q = instantiate(t, seed);
    } catch (error) {
      if (error instanceof TemplateError) continue;
      throw error;
    }
    const prompt = q.unit !== undefined && t.kind === "exact_value" ? `${q.prompt} Give your answer as a number in ${q.unit}.` : q.prompt;
    if (seen.has(prompt)) continue;
    seen.add(prompt);
    const mc = t.kind === "multiple_choice";
    const draft: QuestionDraft = {
      kind: t.kind,
      prompt,
      options: mc ? q.options.map((o) => ({ id: o.id, text: o.text })) : [],
      answer: mc ? (q.correctOptionId ?? "") : q.answer,
      rubric: null,
      hints: a.hints.map((h) => h.trim()).filter((h) => h !== "").slice(0, 3),
      difficulty: Math.min(5, Math.max(1, a.difficulty)),
      is_transfer: a.is_transfer,
      wrong_answer_misconceptions: mc
        ? q.options.flatMap((o) => (o.misconception_key !== undefined && misKeys.has(o.misconception_key) ? [{ answer: o.id, misconception_key: o.misconception_key }] : []))
        : [],
      run_code: "",
      verification_tier: "computed",
      params: { seed: q.seed, values: q.params },
      grading: compareRuleFromTemplate(t),
    };
    if (draftProblems(draft, domain).length === 0) drafts.push(draft);
  }
  return drafts;
}

/**
 * Turns the Template Author's output into questions. A template must parse, pass the property checks over many seeds,
 * and yield at least two usable instances. Keys come from code, so no draft here ever carries a model-written answer.
 */
export function templatedDrafts(output: TemplateAuthorOutput["result"], misKeys: ReadonlySet<string>, seedOffset = 0, domain: Domain = "math"): TemplateBatch {
  const groups: TemplateGroup[] = [];
  const ids = new Set<string>();
  let approved = 0;
  for (const a of output.templates) {
    const template = templateFromAuthored(a);
    if (template === null || ids.has(template.id) || !approveTemplate(template).ok) continue;
    ids.add(template.id);
    approved++;
    const drafts = draftsFrom(template, a, misKeys, seedOffset, domain);
    if (drafts.length >= 2) groups.push({ template, drafts });
  }
  return { authored: output.templates.length, approved, groups };
}

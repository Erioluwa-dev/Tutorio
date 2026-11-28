import {
  answersAgree,
  canonicalKey,
  cPlatformProblems,
  SANDBOX_UNAVAILABLE_ERROR,
  type KeyValue,
  type MarkingScheme,
  type Program,
} from "@tutorio/core";
import {
  addKeyEvidence,
  addKeyEvidenceTx,
  addKeyTokens,
  firstActiveContributor,
  getKeyItem,
  getKeyJobState,
  listConceptNotePassages,
  lockModuleRowsTx,
  listKeyEvidence,
  recordKeyRun,
  reserveKeyCall,
  type Db,
  type KeyEvidenceRow,
  type KeyItem,
} from "@tutorio/db";
import type { z } from "zod";
import { curriculumLoader, runAgentWithRun, type AgentCall, type AnsweringRun, type Env, type RunBuffer, type Scope } from "../env";
import { backoffFor, type JobContext } from "../jobs/runner";
import type { TelemetryErrorHandler } from "../run-telemetry";
import type { CodeRunner } from "../sandbox";
import type { LlmGateway } from "../types";
import { KEY_ROLES, KeyFormalizerSchema, KeyMarkingPointsSchema, KeyReviewSchema, KeySolveSchema } from "./agents";
import { normalizeOptionId } from "./numbers";
import { keyFormalizerPrompt, keyMarkingPointsPrompt, keyReviewPrompt, keySolvePrompt, type KeyPromptItem } from "./prompts";

/**
 * Background key resolution (E-007). One run gathers the evidence an extracted item is still missing, by its key
 * class, and writes each piece through `addKeyEvidence` (C-4), so the status always comes from the E-006 rules. Models
 * only produce evidence; a failed call writes nothing. Every call is counted against the per-run and per-module budgets
 * (D-33) before it is made.
 */

export const JOB_KEYS_RESOLVE = "keys.resolve";
export const JOB_KEYS_MARK_SCHEME = "keys.mark_scheme";
export const KEYS_SWEEP = "keys.sweep";

export interface KeyLimits {
  /** D-33: per module and UTC day. */
  moduleCallsPerDay: number;
  moduleTokensPerDay: number;
  /** D-33: runs per item in one window, and calls per run. */
  runsPerWindow: number;
  callsPerRun: number;
  /** After the window's runs are used, the item waits this long. */
  windowMs: number;
  /** D-33 paper extraction budget, applied to reading one mark scheme. */
  markSchemeCalls: number;
  markSchemeTokens: number;
  /** Characters of mark-scheme text per `markscheme.extract` call, and how many calls one scheme may take. */
  markSchemeWindowChars: number;
  markSchemeMaxWindows: number;
  /** D-34: AI and mark-scheme marking points are capped at the rubric's `must_include` limit. */
  maxMarkingPoints: number;
  /** Passages of the contributor's notes the reviewer sees. */
  notesPassages: number;
  sweepEveryMs: number;
  sweepBatch: number;
}

export const KEY_LIMITS: KeyLimits = {
  moduleCallsPerDay: 300,
  moduleTokensPerDay: 2_000_000,
  runsPerWindow: 3,
  callsPerRun: 5,
  windowMs: 24 * 3_600_000,
  markSchemeCalls: 8,
  markSchemeTokens: 200_000,
  markSchemeWindowChars: 15_000,
  markSchemeMaxWindows: 4,
  maxMarkingPoints: 6,
  notesPassages: 3,
  sweepEveryMs: 10 * 60_000,
  sweepBatch: 200,
};

/** Answers and program output longer than this are not stored as keys (the evidence column's limit). */
export const MAX_KEY_ANSWER_CHARS = 2_000;
const MAX_REVIEW_REASON_CHARS = 500;
/** The sandbox row of a tool result for a shown program: no model wrote it. */
export const SANDBOX_PROVIDER = "sandbox";

export interface KeyDeps {
  db: Db;
  gateway: LlmGateway;
  now: () => Date;
  jobs: Pick<JobContext, "enqueue">;
  /** Python with SymPy (computable items) and C (shown programs); null when no sandbox is available. */
  codeRunner: CodeRunner | null;
  runs?: RunBuffer;
  onTelemetryError?: TelemetryErrorHandler;
  newId?: () => string;
  limits?: Partial<KeyLimits>;
}

export const keyLimits = (deps: Pick<KeyDeps, "limits">): KeyLimits => ({ ...KEY_LIMITS, ...deps.limits });

/** The environment the agent calls run in: no session, so only the run and module budgets bound them. */
export function keyEnv(deps: KeyDeps): Env {
  const courses = curriculumLoader(deps.db, deps.now);
  return {
    db: deps.db,
    gateway: deps.gateway,
    now: deps.now,
    newId: deps.newId ?? (() => crypto.randomUUID()),
    maxLlmCalls: Number.MAX_SAFE_INTEGER,
    runs: deps.runs,
    defaultSlug: undefined,
    curriculum: courses.load,
    forgetCurriculum: courses.forget,
    codeRunner: deps.codeRunner,
    mathChecker: null,
    onGenerationStats: undefined,
    onTelemetryError: deps.onTelemetryError,
  };
}

/** The next UTC midnight: when a module whose daily budget is spent may run again. */
export const nextUtcDay = (now: Date): Date => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));

/** One piece of budgeted work: a run on an item, or the reading of a mark scheme. */
export interface BudgetedWork {
  env: Env;
  scope: Scope;
  moduleId: string;
  limits: KeyLimits;
  calls: number;
  /** The module's daily budget, or the work's own, ran out before a call. */
  budget: boolean;
  /** A model call, a program or the sandbox failed, or a reply did not pass the code checks. */
  failed: boolean;
}

export function startWork(deps: KeyDeps, userId: string, moduleId: string, spend: { maxCalls: number; maxTokens: number }): BudgetedWork {
  const limits = keyLimits(deps);
  return {
    env: keyEnv(deps),
    scope: { userId, sessionId: null, budgetExceeded: false, spend: { tokens: 0, calls: 0, ...spend } },
    moduleId,
    limits,
    calls: 0,
    budget: false,
    failed: false,
  };
}

/**
 * One agent call under both budgets: the work's own (calls and tokens) and the module's day (reserved atomically before
 * the call; the tokens it used are added after). Null when a budget stopped it or the call failed; the flags say which.
 */
export async function budgetedCall<S extends z.ZodType<{ confidence: number }>>(
  w: BudgetedWork,
  call: AgentCall<S>,
): Promise<{ output: z.output<S>; run: AnsweringRun } | null> {
  const spend = w.scope.spend;
  if (w.budget || (spend !== undefined && (spend.calls >= spend.maxCalls || spend.tokens >= spend.maxTokens))) {
    w.budget = true;
    return null;
  }
  const now = w.env.now();
  if (!(await reserveKeyCall(w.env.db, w.moduleId, now, { calls: w.limits.moduleCallsPerDay, tokens: w.limits.moduleTokensPerDay }))) {
    w.budget = true;
    return null;
  }
  const before = spend?.tokens ?? 0;
  w.calls += 1;
  const res = await runAgentWithRun(w.env, w.scope, { ...call, recordOutput: false });
  await addKeyTokens(w.env.db, w.moduleId, now, (spend?.tokens ?? 0) - before);
  if (res === null) w.failed = true;
  return res;
}

// ---------- reading the item and its evidence ----------

const promptItem = (item: KeyItem): KeyPromptItem => ({ prompt: item.prompt, stem: item.stem ?? "", options: item.options, marks: item.marks });

/**
 * The program a `code`-class item shows (the student predicts its output): the last fenced code block in the prompt,
 * in the question's language. ASSUMPTION to confirm with E-005, which stores extracted items: the shown program is kept
 * in the prompt as a Markdown fenced block. Null when there is none, and the item is keyed like a closed answer.
 */
export function shownProgram(item: Pick<KeyItem, "prompt" | "language" | "codeInput" | "codeFiles">): Program | null {
  const blocks = [...item.prompt.matchAll(/```[^\n]*\n([\s\S]*?)```/g)].map((m) => m[1] ?? "");
  const source = blocks.at(-1)?.trimEnd() ?? "";
  if (source.trim() === "") return null;
  return {
    language: item.language,
    source,
    ...(item.codeInput !== null && { stdin: item.codeInput }),
    ...(item.codeFiles !== null && { files: item.codeFiles }),
  };
}

interface Row {
  row: KeyEvidenceRow;
  value: KeyValue | null;
}

const valueOf = (r: KeyEvidenceRow): KeyValue | null =>
  r.answer !== null ? { kind: "answer", answer: r.answer } : r.marking !== null ? { kind: "marking", scheme: r.marking } : null;

/** Active evidence in the order `recomputeKeyStatus` gives `resolveKey` (created_at, then id). */
async function activeEvidence(db: Db, questionId: string): Promise<Row[]> {
  return (await listKeyEvidence(db, questionId)).filter((r) => r.withdrawnAt === null).map((row) => ({ row, value: valueOf(row) }));
}

function sameValue(item: KeyItem, a: KeyValue, b: KeyValue): boolean {
  if (a.kind === "answer" && b.kind === "answer") {
    const grading = item.grading ?? undefined;
    return answersAgree({ answer_type: item.answerType, ...(grading !== undefined && { grading }) }, a.answer, b.answer);
  }
  if (a.kind === "marking" && b.kind === "marking") return canonicalKey(a) === canonicalKey(b);
  return false;
}

const proposals = (rows: readonly Row[], source: KeyEvidenceRow["source"]): (Row & { value: KeyValue })[] =>
  rows.filter((r): r is Row & { value: KeyValue } => r.row.source === source && r.row.verdict === "proposes" && r.value !== null);

const differentProviders = (a: string | null, b: string | null): boolean => a !== null && b !== null && a !== b;

/** The latest decisive (approve or reject) or unsure AI review of exactly this key. */
function latestReview(rows: readonly Row[], key: KeyValue): KeyEvidenceRow | undefined {
  const target = canonicalKey(key);
  return rows.filter((r) => r.row.source === "ai_review" && r.row.targetKey === target).at(-1)?.row;
}

/**
 * The first agreeing pair from two different known providers, in the order `resolveKey` checks them (tools first, as
 * provider `tool`, then solves), so the reviewed key is exactly the one the rules look a review up for.
 */
function agreeingPair(item: KeyItem, rows: readonly Row[]): KeyValue | null {
  const all = [...proposals(rows, "tool").map((t) => ({ value: t.value, provider: "tool" })), ...proposals(rows, "solve").map((s) => ({ value: s.value, provider: s.row.provider }))];
  for (const [i, a] of all.entries()) {
    for (const b of all.slice(i + 1)) if (differentProviders(a.provider, b.provider) && sameValue(item, a.value, b.value)) return a.value;
  }
  return null;
}

// ---------- the steps of a run ----------

interface RunCtx {
  deps: KeyDeps;
  item: KeyItem;
  userId: string;
  w: BudgetedWork;
  evidence: number;
}

const ref = (item: KeyItem): string => `question:${item.questionId}`;

async function write(ctx: RunCtx, input: Omit<Parameters<typeof addKeyEvidence>[1], "questionId">): Promise<void> {
  const saved = await ctx.deps.db.transaction(async (tx) => {
    await lockModuleRowsTx(tx, [ctx.item.moduleId]);
    const current = await getKeyItem(tx, ctx.item.questionId);
    if (current === null || current.scrubbed || current.aliasOf !== null || current.shared !== ctx.item.shared ||
      current.updatedAt.getTime() !== ctx.item.updatedAt.getTime()) return false;
    await addKeyEvidenceTx(tx, { questionId: ctx.item.questionId, ...input }, ctx.deps.now());
    return true;
  });
  if (saved) ctx.evidence += 1;
}

/** A solve's answer in stored form, or null when it cannot be a key (empty, too long, or not one of the options). */
function solvedAnswer(item: KeyItem, answer: string): string | null {
  const a = answer.trim();
  if (a === "" || a.length > MAX_KEY_ANSWER_CHARS) return null;
  if (item.answerType !== "multiple_choice") return a;
  const id = normalizeOptionId(a);
  return id !== null && item.options.some((o) => o.id.toLowerCase() === id) ? id : null;
}

/**
 * One independent solve, written as `solve` evidence with the provider that actually answered (D-16c). An `unsure`
 * reply, or an answer that cannot be a key, is written as `unsure`: a solve ran, and it agrees with nothing.
 */
async function solve(ctx: RunCtx, tier: "verifier" | "standard", avoid: readonly string[]): Promise<boolean> {
  const res = await budgetedCall(ctx.w, {
    tier,
    role: KEY_ROLES.solve,
    ...keySolvePrompt(promptItem(ctx.item)),
    schema: KeySolveSchema,
    inputReference: ref(ctx.item),
    ...(avoid.length > 0 && { avoid: [...new Set(avoid)].map((provider) => ({ provider })) }),
  });
  if (res === null) return false;
  const answer = res.output.result.unsure ? null : solvedAnswer(ctx.item, res.output.result.answer);
  await write(ctx, {
    source: "solve",
    verdict: answer === null ? "unsure" : "proposes",
    value: answer === null ? null : { kind: "answer", answer },
    provider: res.run.provider,
    model: res.run.model,
    traceId: res.run.traceId,
    confidence: res.output.confidence,
  });
  return true;
}

/** The AI key reviewer on one key; up to 3 passages of the contributor's notes on the item's concepts, fenced. */
async function review(ctx: RunCtx, key: KeyValue): Promise<boolean> {
  const notes = ctx.item.shared ? [] : await listConceptNotePassages(ctx.deps.db, {
    userId: ctx.userId, moduleId: ctx.item.moduleId, conceptIds: ctx.item.conceptIds, limit: ctx.w.limits.notesPassages,
  });
  const res = await budgetedCall(ctx.w, {
    tier: "reasoning",
    role: KEY_ROLES.reviewer,
    ...keyReviewPrompt(promptItem(ctx.item), key, notes),
    schema: KeyReviewSchema,
    inputReference: ref(ctx.item),
  });
  if (res === null) return false;
  const verdict = res.output.result.verdict === "approve" ? "approves" : res.output.result.verdict === "reject" ? "rejects" : "unsure";
  const reason = res.output.result.reason.trim().slice(0, MAX_REVIEW_REASON_CHARS);
  await write(ctx, {
    source: "ai_review",
    verdict,
    targetKey: canonicalKey(key),
    provider: res.run.provider,
    model: res.run.model,
    traceId: res.run.traceId,
    note: reason === "" ? null : reason,
    confidence: res.output.confidence,
  });
  return true;
}

/** Reviews `key` unless an approve or reject of exactly it is already recorded. */
async function reviewIfUndecided(ctx: RunCtx, rows: readonly Row[], key: KeyValue): Promise<void> {
  const last = latestReview(rows, key);
  if (last === undefined || last.verdict === "unsure") await review(ctx, key);
}

/**
 * Closed rules (and code items without a sandbox). With a mark scheme, one solve is enough to test it (D-16b). Without
 * one: solve A on the verifier tier, solve B on the standard tier avoiding every provider that already solved it, and
 * once two providers agree, the reviewer on that answer.
 */
async function closedRun(ctx: RunCtx): Promise<void> {
  let rows = await activeEvidence(ctx.deps.db, ctx.item.questionId);
  const solveRows = rows.filter((r) => r.row.source === "solve");
  const ranTool = proposals(rows, "tool").length > 0;
  if (proposals(rows, "mark_scheme").length > 0) {
    if (solveRows.length === 0 && !ranTool) await solve(ctx, "verifier", []);
    return;
  }
  if (agreeingPair(ctx.item, rows) === null) {
    if (solveRows.length === 0 && !ranTool) {
      if (!(await solve(ctx, "verifier", []))) return;
      rows = await activeEvidence(ctx.deps.db, ctx.item.questionId);
    }
    const seen = rows.filter((r) => r.row.source === "solve").flatMap((r) => (r.row.provider === null ? [] : [r.row.provider]));
    if (!(await solve(ctx, "standard", seen))) return;
    rows = await activeEvidence(ctx.deps.db, ctx.item.questionId);
  }
  const pair = agreeingPair(ctx.item, rows);
  if (pair !== null) await reviewIfUndecided(ctx, rows, pair);
}

/** Computable (D-16a): the formaliser writes a SymPy program, the sandbox runs it, and one solve from another provider. */
async function computableRun(ctx: RunCtx): Promise<void> {
  let rows = await activeEvidence(ctx.deps.db, ctx.item.questionId);
  if (proposals(rows, "tool").length === 0) {
    const runner = ctx.deps.codeRunner;
    if (runner === null || runner.supports?.("python") === false) {
      ctx.w.failed = true; // no sandbox: nothing can be computed now; try again later
      return;
    }
    const res = await budgetedCall(ctx.w, {
      tier: "standard",
      role: KEY_ROLES.formalizer,
      ...keyFormalizerPrompt(promptItem(ctx.item)),
      schema: KeyFormalizerSchema,
      inputReference: ref(ctx.item),
    });
    if (res === null) return;
    const program = res.output.result.program;
    if (res.output.result.unsure || program.trim() === "") return; // not computable this way: nothing to record
    const [out] = await runner.run([program], { sympy: true });
    const printed = out?.ok === true ? out.stdout.trim() : "";
    // The program must print exactly one line: the answer. Anything else is a failed program, not evidence.
    if (out?.ok !== true || printed === "" || printed.includes("\n") || printed.length > MAX_KEY_ANSWER_CHARS) {
      ctx.w.failed = true;
      return;
    }
    await write(ctx, { source: "tool", verdict: "proposes", value: { kind: "answer", answer: printed }, provider: res.run.provider, model: res.run.model, traceId: res.run.traceId });
    rows = await activeEvidence(ctx.deps.db, ctx.item.questionId);
  }
  if (proposals(rows, "mark_scheme").length > 0) return; // tool and mark scheme decide it
  const tools = proposals(rows, "tool");
  const confirmed = proposals(rows, "solve").some((s) => tools.some((t) => differentProviders(t.row.provider, s.row.provider)));
  if (!confirmed) await solve(ctx, "verifier", tools.flatMap((t) => (t.row.provider === null ? [] : [t.row.provider])));
}

type CodeOutcome = "done" | "closed" | "platform_dependent";

/** A shown program: run it in the sandbox (C platform checks as E-018). Without a sandbox the closed rules apply. */
async function codeRun(ctx: RunCtx): Promise<CodeOutcome> {
  const rows = await activeEvidence(ctx.deps.db, ctx.item.questionId);
  if (proposals(rows, "tool").length > 0) return "done";
  const program = shownProgram(ctx.item);
  const runner = ctx.deps.codeRunner;
  if (program === null || runner === null) return "closed";
  const language = typeof program === "string" ? "python" : program.language;
  if (!(runner.supports?.(language) ?? language === "python")) return "closed";
  const source = typeof program === "string" ? program : program.source;
  if (language === "c" && cPlatformProblems(source).length > 0) return "platform_dependent";
  const [r] = await runner.run([program]);
  if (r === undefined || (!r.ok && r.error === SANDBOX_UNAVAILABLE_ERROR)) return "closed";
  if (!r.ok) {
    ctx.w.failed = true;
    return "done";
  }
  if (language === "c" && (r.warnings ?? []).length > 0) return "platform_dependent";
  const printed = r.stdout.replace(/\s+$/, "");
  if ((r.exitCode !== undefined && r.exitCode !== 0) || printed === "" || printed.length > MAX_KEY_ANSWER_CHARS) {
    ctx.w.failed = true;
    return "done";
  }
  await write(ctx, { source: "tool", verdict: "proposes", value: { kind: "answer", answer: printed }, provider: SANDBOX_PROVIDER });
  return "done";
}

/** Code checks on AI marking points (D-34): 1 to 6 points, positive marks that add up to the item's marks when known. */
export function validateMarkingPoints(
  out: { points: readonly { description: string; marks: number }[]; partial_min: number },
  itemMarks: number | null,
  maxPoints: number,
): MarkingScheme | null {
  const points = out.points.map((p, i) => ({ id: `p${String(i + 1)}`, description: p.description.trim(), marks: p.marks }));
  if (points.length < 1 || points.length > maxPoints) return null;
  if (points.some((p) => p.description === "" || p.description.length > 300 || !Number.isFinite(p.marks) || p.marks <= 0)) return null;
  const total = points.reduce((n, p) => n + p.marks, 0);
  if (itemMarks !== null && Math.abs(total - itemMarks) > 1e-6) return null;
  if (!Number.isFinite(out.partial_min) || out.partial_min < 1 || out.partial_min > points.length) return null;
  return { points, partial_min: out.partial_min };
}

/** Open items: review a mark scheme if there is one; otherwise marking points (again, after a rejection) and their review. */
async function openRun(ctx: RunCtx): Promise<void> {
  const rows = await activeEvidence(ctx.deps.db, ctx.item.questionId);
  const ms = proposals(rows, "mark_scheme")[0];
  if (ms !== undefined) {
    await reviewIfUndecided(ctx, rows, ms.value);
    return;
  }
  let points = proposals(rows, "ai_marking_points").at(-1)?.value;
  if (points === undefined || latestReview(rows, points)?.verdict === "rejects") {
    const res = await budgetedCall(ctx.w, {
      tier: "standard",
      role: KEY_ROLES.markingPoints,
      ...keyMarkingPointsPrompt(promptItem(ctx.item), ctx.w.limits.maxMarkingPoints),
      schema: KeyMarkingPointsSchema,
      inputReference: ref(ctx.item),
    });
    if (res === null) return;
    const scheme = validateMarkingPoints(res.output.result, ctx.item.marks, ctx.w.limits.maxMarkingPoints);
    if (scheme === null) {
      ctx.w.failed = true;
      return;
    }
    points = { kind: "marking", scheme };
    await write(ctx, { source: "ai_marking_points", verdict: "proposes", value: points, provider: res.run.provider, model: res.run.model, traceId: res.run.traceId, confidence: res.output.confidence });
    await review(ctx, points);
    return;
  }
  await reviewIfUndecided(ctx, rows, points);
}

// ---------- one run ----------

export type KeyRunOutcome = "done" | "budget" | "skipped";

/** Why an item is not worked on now; null when it is. */
function notEligible(item: KeyItem | null): string | null {
  if (item === null) return "not_found";
  if (!item.confirmed || item.scrubbed || item.aliasOf !== null) return "not_active";
  if (item.needsDiagram) return "needs_diagram";
  if (item.keyStatus === "unkeyed" || item.keyStatus === "proposed") return null;
  // An open item verified by its mark scheme still gets the reviewer's look at that scheme (acceptance 3).
  if (item.keyStatus === "verified" && item.keyRule === "open.mark_scheme") return null;
  return "settled";
}

/**
 * One run on one item (acceptance 3 to 5). Records the run in `key_job_state`: a failure is retried with backoff and,
 * once the window's runs are used, the item waits for the window to pass; a spent module waits for the next UTC day.
 */
export async function resolveQuestionKey(deps: KeyDeps, questionId: string): Promise<{ calls: number; evidence: number; outcome: KeyRunOutcome }> {
  const { db } = deps;
  const limits = keyLimits(deps);
  const item = await getKeyItem(db, questionId);
  const userId = item === null ? null : await firstActiveContributor(db, questionId);
  const reason = notEligible(item) ?? (userId === null ? "no_contributor" : null);
  if (item === null) return { calls: 0, evidence: 0, outcome: "skipped" };
  const recordRun = (input: Parameters<typeof recordKeyRun>[2]) => db.transaction(async (tx) => {
    await lockModuleRowsTx(tx, [item.moduleId]);
    const current = await getKeyItem(tx, questionId);
    if (current !== null && current.updatedAt.getTime() === item.updatedAt.getTime()) await recordKeyRun(tx, questionId, input);
  });
  if (reason !== null || userId === null) {
    await recordRun({ now: deps.now(), outcome: `skipped:${reason ?? "no_contributor"}`, countRun: false, nextEligibleAt: new Date(deps.now().getTime() + limits.windowMs) });
    return { calls: 0, evidence: 0, outcome: "skipped" };
  }

  const w = startWork(deps, userId, item.moduleId, { maxCalls: limits.callsPerRun, maxTokens: limits.moduleTokensPerDay });
  const ctx: RunCtx = { deps, item, userId, w, evidence: 0 };
  let skip: string | null = null;
  switch (item.keyClass) {
    case "code": {
      const c = await codeRun(ctx);
      if (c === "closed") await closedRun(ctx);
      if (c === "platform_dependent") skip = "platform_dependent";
      break;
    }
    case "computable":
      await computableRun(ctx);
      break;
    case "closed":
      await closedRun(ctx);
      break;
    case "open":
      await openRun(ctx);
      break;
  }

  const now = deps.now();
  // A per-run cap is not the module's budget: the run simply stops and the next one carries on.
  const moduleSpent = w.budget && w.scope.spend !== undefined && w.scope.spend.calls < w.scope.spend.maxCalls && w.scope.spend.tokens < w.scope.spend.maxTokens;
  if (moduleSpent) {
    await recordRun({ now, outcome: "budget", countRun: w.calls > 0, nextEligibleAt: nextUtcDay(now) });
    return { calls: w.calls, evidence: ctx.evidence, outcome: "budget" };
  }
  if (skip !== null && w.calls === 0 && !w.failed) {
    await recordRun({ now, outcome: `skipped:${skip}`, countRun: false, nextEligibleAt: new Date(now.getTime() + limits.windowMs) });
    return { calls: 0, evidence: 0, outcome: "skipped" };
  }
  const runs = ((await getKeyJobState(db, questionId))?.runs ?? 0) + 1;
  const wait = runs >= limits.runsPerWindow ? limits.windowMs : backoffFor(runs);
  await recordRun({ now, outcome: w.failed ? "failed" : "done", countRun: true, nextEligibleAt: new Date(now.getTime() + wait) });
  return { calls: w.calls, evidence: ctx.evidence, outcome: "done" };
}

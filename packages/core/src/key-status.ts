import { z } from "zod";
import { normalizeProgramOutput } from "./answer-grading";
import type { AnswerType, Question } from "./curriculum";
import { compareAnswer } from "./grading";
import type { Rubric } from "./rubric";

/**
 * D-10 key status (E-006, C-1). Models and people produce evidence about a question's key; this module alone decides
 * what that evidence adds up to. `resolveKey` is the only place a status is decided, and it is a pure function of
 * the recorded evidence and the open wrong-answer reports, so every decision can be replayed and audited.
 */

export const KEY_STATUSES = ["unkeyed", "proposed", "verified", "disputed"] as const;
export type KeyStatus = (typeof KEY_STATUSES)[number];
export const KeyStatusSchema = z.enum(KEY_STATUSES);

export const PAST_ITEM_TYPES = ["mcq", "exact_value", "calculation", "short_answer", "essay", "code"] as const;
export type PastItemType = (typeof PAST_ITEM_TYPES)[number];

export const KEY_CLASSES = ["computable", "code", "closed", "open"] as const;
export type KeyClass = (typeof KEY_CLASSES)[number];
export const KeyClassSchema = z.enum(KEY_CLASSES);

export const KEY_EVIDENCE_SOURCES = ["mark_scheme", "tool", "solve", "ai_review", "ai_marking_points", "human"] as const;
export type KeyEvidenceSource = (typeof KEY_EVIDENCE_SOURCES)[number];
export const KEY_VERDICTS = ["proposes", "approves", "rejects", "unsure", "verify", "dispute"] as const;
export type KeyVerdict = (typeof KEY_VERDICTS)[number];

export interface MarkingPoint {
  id: string;
  description: string;
  marks: number;
}
export interface MarkingScheme {
  points: MarkingPoint[];
  partial_min: number;
}
export type KeyValue = { kind: "answer"; answer: string } | { kind: "marking"; scheme: MarkingScheme };

export interface KeyEvidence {
  id: string;
  source: KeyEvidenceSource;
  verdict: KeyVerdict;
  value: KeyValue | null;
  target_key: string | null;
  provider: string | null;
  model: string | null;
  actor_role: "admin" | "teacher" | null;
  created_at: string; // ISO
}

export interface KeyResolutionInput {
  keyClass: KeyClass;
  /** The question is not under D-10 (authored or generated): its status is null unless a human or a report says otherwise. */
  legacy: boolean;
  /** Active rows only. */
  evidence: readonly KeyEvidence[];
  openWrongAnswerReports: readonly { id: string; created_at: string }[];
  /** The question's own deterministic equivalence. */
  sameAnswer: (a: string, b: string) => boolean;
}

export type KeyRule =
  | "human.verify" | "human.dispute" | "report.open" | "legacy"
  | "mark_schemes.disagree"
  | "computable.tool_agreed" | "computable.tool_mark_scheme" | "computable.conflict"
  | "code.sandbox" | "code.conflict"
  | "closed.mark_scheme" | "closed.mark_scheme_contradicted" | "closed.two_solves_reviewed" | "closed.solves_disagree" | "closed.reviewer_rejected"
  | "open.mark_scheme" | "open.mark_scheme_rejected" | "open.ai_only" | "open.ai_rejected"
  | "proposed.single_source" | "unkeyed.no_evidence";

/**
 * `key` is the key the question should hold after this resolution. Null means "no new key": the stored key is left
 * as it is (a legacy question keeps its authored key; a disputed or unkeyed item keeps whatever it last had, which
 * nothing grades against while it is in that state).
 */
export interface KeyResolution {
  status: KeyStatus | null;
  key: KeyValue | null;
  rule: KeyRule;
  evidence_ids: string[];
}

/** Open keys (marking points) count for mastery only after rubric grading passes E-017 (D-32). Flipped by a reviewed commit. */
export const OPEN_KEYS_COUNT_FOR_MASTERY = false;

// ---------- canonical forms ----------

/** A stable string for a key: equal keys give equal strings. Marking points are sorted by id. */
export function canonicalKey(v: KeyValue): string {
  if (v.kind === "answer") return JSON.stringify(["answer", v.answer.trim()]);
  const points = [...v.scheme.points]
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((p) => [p.id, p.description.trim(), p.marks]);
  return JSON.stringify(["marking", v.scheme.partial_min, points]);
}

/**
 * The rubric the Evaluator grades an open item with. Points become `must_include` criteria in order; marks per point
 * are not carried (the rubric counts criteria, D-4), and `partial_min` is kept within what the rubric accepts.
 */
export function toRubric(s: MarkingScheme): Rubric {
  const must_include = s.points.map((p) => ({ id: p.id, description: p.description }));
  const partial_min = Math.min(Math.max(s.partial_min, 0.5), Math.max(must_include.length, 0.5));
  return { profile: "worked_solution", must_include, common_mistakes: [], no_credit: [], partial_min };
}

/** Domains whose numeric answers SymPy can recompute (D-16a, D-26). */
const COMPUTABLE_DOMAINS: ReadonlySet<string> = new Set(["math", "statistics", "physics"]);

/**
 * Which verification rules apply to an extracted item. `programInQuestion`: the question shows a program and asks
 * for its output, so the sandbox can produce the key. A program the student must write has no single program to
 * run, so its expected output is keyed like any closed answer.
 */
export function keyClassFor(itemType: PastItemType, domain: string, programInQuestion: boolean): KeyClass {
  switch (itemType) {
    case "code":
      return programInQuestion ? "code" : "closed";
    case "mcq":
      return "closed";
    case "exact_value":
    case "calculation":
      return COMPUTABLE_DOMAINS.has(domain) ? "computable" : "closed";
    case "short_answer":
    case "essay":
      return "open";
  }
}

/** The class an authored or generated question would have; used only when a human or a report acts on it. */
export function legacyKeyClass(answerType: AnswerType): KeyClass {
  switch (answerType) {
    case "multiple_choice":
    case "exact_value":
      return "closed";
    case "code":
      return "code";
    case "free_text":
      return "open";
  }
}

/**
 * Whether attempts on a question with this key move mastery. Null status (authored and generated questions) always
 * does, as before D-10. A null class means the question has no D-10 class (legacy), so the open gate does not apply.
 */
export function keyCountsForMastery(
  status: KeyStatus | null,
  keyClass: KeyClass | null,
  opts: { openKeysCount?: boolean } = {},
): boolean {
  if (status === null) return true;
  if (status !== "verified") return false;
  return keyClass !== "open" || (opts.openKeysCount ?? OPEN_KEYS_COUNT_FOR_MASTERY);
}

/** How single-question practice may use the key. */
export function practiceUse(status: KeyStatus | null): "graded" | "graded_with_caveat" | "ungraded" {
  if (status === null || status === "verified") return "graded";
  if (status === "proposed") return "graded_with_caveat";
  return "ungraded";
}

/**
 * The question's own deterministic equivalence for two answers: option ids for multiple choice, program output for
 * code, and the code-first comparison (with the question's grading rule) otherwise. Symmetric by construction.
 */
export function answersAgree(q: Pick<Question, "answer_type" | "grading">, a: string, b: string): boolean {
  switch (q.answer_type) {
    case "multiple_choice":
      return a.trim().toLowerCase() === b.trim().toLowerCase();
    case "code":
      return normalizeProgramOutput(a) === normalizeProgramOutput(b);
    case "exact_value":
    case "free_text":
      return compareAnswer(a, b, q.grading) && compareAnswer(b, a, q.grading);
  }
}

// ---------- resolveKey ----------

interface Proposal {
  row: KeyEvidence;
  value: KeyValue;
  /** Provider used for "different providers" (D-16c); tool rows in the closed rules count as provider `tool`. */
  provider: string | null;
}

const byTime = (a: KeyEvidence, b: KeyEvidence): number => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0);
/** Latest by time; on equal times the later row in input order wins. */
function latest<T extends KeyEvidence>(rows: readonly T[]): T | undefined {
  return rows.reduce<T | undefined>((best, r) => (best === undefined || byTime(r, best) >= 0 ? r : best), undefined);
}

function proposals(evidence: readonly KeyEvidence[], source: KeyEvidenceSource): Proposal[] {
  return evidence
    .filter((e) => e.source === source && e.verdict === "proposes" && e.value !== null)
    .map((e) => ({ row: e, value: e.value as KeyValue, provider: e.provider }));
}

/** Two providers are different only when both are known and not equal (D-16c). */
const differentProviders = (a: string | null, b: string | null): boolean => a !== null && b !== null && a !== b;

export function resolveKey(input: KeyResolutionInput): KeyResolution {
  const { evidence } = input;
  const agree = (a: KeyValue, b: KeyValue): boolean => {
    if (a.kind === "answer" && b.kind === "answer") return input.sameAnswer(a.answer, b.answer);
    if (a.kind === "marking" && b.kind === "marking") return canonicalKey(a) === canonicalKey(b);
    return false;
  };
  const ids = (...rows: (KeyEvidence | undefined)[]): string[] => rows.flatMap((r) => (r === undefined ? [] : [r.id]));
  const out = (status: KeyStatus | null, key: KeyValue | null, rule: KeyRule, evidenceIds: string[]): KeyResolution => ({
    status,
    key,
    rule,
    evidence_ids: evidenceIds,
  });
  /** AI reviews of exactly this key, latest last. */
  const reviewsOf = (v: KeyValue): KeyEvidence[] =>
    evidence.filter((e) => e.source === "ai_review" && e.target_key === canonicalKey(v) && (e.verdict === "approves" || e.verdict === "rejects" || e.verdict === "unsure"));

  // 1. Human: an admin's latest decision beats every teacher decision, whatever the order (D-16d).
  const human = evidence.filter((e) => e.source === "human" && (e.verdict === "verify" || e.verdict === "dispute"));
  const decision = latest(human.filter((e) => e.actor_role === "admin")) ?? latest(human.filter((e) => e.actor_role !== "admin"));
  const reportAfterDecision = decision !== undefined && input.openWrongAnswerReports.some((r) => r.created_at > decision.created_at);
  if (decision !== undefined && !reportAfterDecision) {
    return decision.verdict === "verify"
      ? out("verified", decision.value, "human.verify", ids(decision))
      : out("disputed", null, "human.dispute", ids(decision));
  }

  // 2. Report: an open wrong-answer report disputes any question (D-15).
  if (input.openWrongAnswerReports.length > 0) return out("disputed", null, "report.open", []);

  // 3. Legacy: authored and generated questions stay outside D-10 unless a human or a report acts.
  if (input.legacy) return out(null, null, "legacy", []);

  // 4. Mark schemes disagree.
  const marks = proposals(evidence, "mark_scheme");
  const ms = marks[0];
  const msConflict = marks.find((m) => ms !== undefined && !agree(ms.value, m.value));
  if (ms !== undefined && msConflict !== undefined) return out("disputed", null, "mark_schemes.disagree", ids(ms.row, msConflict.row));

  const tools = proposals(evidence, "tool");
  const solveRows = evidence.filter((e) => e.source === "solve" && (e.verdict === "proposes" || e.verdict === "unsure"));
  const solves = proposals(evidence, "solve");

  const closed = (): KeyResolution => {
    // A tool value counts as a solve with provider `tool`.
    const all: Proposal[] = [...tools.map((t) => ({ ...t, provider: "tool" })), ...solves];
    if (ms !== undefined) {
      const contradicting = all.find((s) => !agree(s.value, ms.value));
      if (contradicting !== undefined) return out("disputed", null, "closed.mark_scheme_contradicted", ids(ms.row, contradicting.row));
      const rejectingReview = reviewsOf(ms.value).find((r) => r.verdict === "rejects");
      if (rejectingReview !== undefined) return out("disputed", null, "closed.mark_scheme_contradicted", ids(ms.row, rejectingReview));
      // D-16b: a mark scheme verifies only once at least one independent solve has run (an `unsure` one included).
      const ran = tools[0]?.row ?? solveRows[0];
      if (ran !== undefined) return out("verified", ms.value, "closed.mark_scheme", ids(ms.row, ran));
      return out("proposed", ms.value, "proposed.single_source", ids(ms.row));
    }
    const pair = agreeingPair(all, agree);
    if (pair !== null) {
      const [a, b] = pair;
      const review = latest(reviewsOf(a.value));
      if (review?.verdict === "approves") return out("verified", a.value, "closed.two_solves_reviewed", ids(a.row, b.row, review));
      if (review?.verdict === "rejects") return out("disputed", null, "closed.reviewer_rejected", ids(a.row, b.row, review));
      return out("proposed", a.value, "proposed.single_source", ids(a.row, b.row));
    }
    const providers = new Set(all.flatMap((s) => (s.provider === null ? [] : [s.provider])));
    if (providers.size >= 2) return out("disputed", null, "closed.solves_disagree", ids(...all.map((s) => s.row)));
    const first = all[0];
    if (first !== undefined) return out("proposed", first.value, "proposed.single_source", ids(first.row));
    return out("unkeyed", null, "unkeyed.no_evidence", []);
  };

  // 5. By class.
  switch (input.keyClass) {
    case "computable": {
      const t = tools[0];
      const toolConflict = tools.find((x) => t !== undefined && !agree(t.value, x.value));
      if (t !== undefined && toolConflict !== undefined) return out("disputed", null, "computable.conflict", ids(t.row, toolConflict.row));
      if (t !== undefined && ms !== undefined) {
        return agree(t.value, ms.value)
          ? out("verified", t.value, "computable.tool_mark_scheme", ids(t.row, ms.row))
          : out("disputed", null, "computable.conflict", ids(t.row, ms.row));
      }
      if (t !== undefined) {
        const confirming = solves.find((s) => agree(s.value, t.value) && tools.some((x) => differentProviders(x.provider, s.provider)));
        if (confirming !== undefined) return out("verified", t.value, "computable.tool_agreed", ids(t.row, confirming.row));
        if (solves.length > 0 && solves.every((s) => !agree(s.value, t.value))) {
          return out("disputed", null, "computable.conflict", ids(t.row, ...solves.map((s) => s.row)));
        }
        return out("proposed", t.value, "proposed.single_source", ids(t.row));
      }
      const proposal = ms ?? solves[0];
      if (proposal !== undefined) return out("proposed", proposal.value, "proposed.single_source", ids(proposal.row));
      return out("unkeyed", null, "unkeyed.no_evidence", []);
    }
    case "code": {
      const t = tools[0];
      if (t === undefined) return closed(); // sandbox unavailable
      const toolConflict = tools.find((x) => !agree(t.value, x.value));
      if (toolConflict !== undefined) return out("disputed", null, "code.conflict", ids(t.row, toolConflict.row));
      if (ms !== undefined && !agree(ms.value, t.value)) return out("disputed", null, "code.conflict", ids(t.row, ms.row));
      return out("verified", t.value, "code.sandbox", ids(t.row, ms?.row));
    }
    case "closed":
      return closed();
    case "open": {
      if (ms !== undefined) {
        const rejecting = reviewsOf(ms.value).find((r) => r.verdict === "rejects");
        return rejecting !== undefined
          ? out("disputed", null, "open.mark_scheme_rejected", ids(ms.row, rejecting))
          : out("verified", ms.value, "open.mark_scheme", ids(ms.row));
      }
      const points = latest(proposals(evidence, "ai_marking_points").map((p) => p.row));
      if (points?.value != null) {
        const review = latest(reviewsOf(points.value));
        return review?.verdict === "rejects"
          ? out("unkeyed", null, "open.ai_rejected", ids(points, review))
          : out("proposed", points.value, "open.ai_only", ids(points, review));
      }
      return out("unkeyed", null, "unkeyed.no_evidence", []);
    }
  }
}

/** The first pair (in input order) of agreeing proposals from two different known providers. */
function agreeingPair(all: readonly Proposal[], agree: (a: KeyValue, b: KeyValue) => boolean): [Proposal, Proposal] | null {
  for (const [i, a] of all.entries()) {
    for (const b of all.slice(i + 1)) {
      if (differentProviders(a.provider, b.provider) && agree(a.value, b.value)) return [a, b];
    }
  }
  return null;
}

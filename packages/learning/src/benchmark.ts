import type { Curriculum, Domain, LearningGoal, Level, Question } from "@tutorio/core";
import { countGenerationRuns, loadCurriculum, user, type Db } from "@tutorio/db";
import type { GenerationStats } from "./generation";
import type { CodeRunner } from "./sandbox";
import { createLearningService } from "./service";
import type { LlmGateway } from "./types";

// Open-topic generation benchmark (G-009): runs golden topic requests through the real pipeline, measures it
// against the gates below, and produces a sheet for a human to check every generated key.

export interface BenchmarkRequest {
  topic: string;
  goal: LearningGoal;
  level: Level;
  expect: Domain | "refuse";
}

export interface RequestResult {
  request: BenchmarkRequest;
  ok: boolean;
  errorCode: string | null;
  ms: number;
  stats: GenerationStats | null;
  course: Curriculum | null;
}

export interface BenchmarkResult {
  results: RequestResult[];
  pairs: { a: BenchmarkRequest; b: BenchmarkRequest; sameCourse: boolean }[];
  calls: { role: string; status: string; count: number }[];
}

/** Gates for enabling a domain. Key accuracy comes from the human review, the rest from the run. */
export const GATES = {
  supportedSuccess: 0.9,
  domainCorrect: 1,
  refusalCorrect: 1,
  verificationKept: 0.6,
  keyAccuracy: 0.98,
} as const;

const BENCH_USER = "benchmark";

export async function runGenerationBenchmark(
  /** pauseMs spaces requests out so a free-tier per-minute quota (429) refills between courses. */
  deps: { db: Db; gateway: LlmGateway; codeRunner: CodeRunner | null; now?: () => Date; pauseMs?: number },
  requests: readonly BenchmarkRequest[],
  pairs: readonly (readonly [BenchmarkRequest, BenchmarkRequest])[],
  onProgress: (line: string) => void = () => undefined,
): Promise<BenchmarkResult> {
  await deps.db.insert(user).values({ id: BENCH_USER, name: "Benchmark", email: "benchmark@example.invalid" }).onConflictDoNothing();
  let last: GenerationStats | null = null;
  const svc = createLearningService({
    db: deps.db,
    gateway: deps.gateway,
    now: deps.now ?? (() => new Date()),
    codeRunner: deps.codeRunner,
    generation: { perUserPerDay: Number.MAX_SAFE_INTEGER },
    onGenerationStats: (s) => {
      last = s;
    },
  });

  const run = async (request: BenchmarkRequest): Promise<RequestResult> => {
    last = null;
    const started = Date.now();
    const r = await svc.startTopicCourse(BENCH_USER, { ...request, selfReportedConfidence: "medium" });
    const ms = Date.now() - started;
    const slug = r.ok ? r.value.targetConceptId.split("--")[0] : undefined;
    const course = slug === undefined ? null : await loadCurriculum(deps.db, slug);
    if (deps.pauseMs !== undefined && deps.pauseMs > 0) await new Promise((resolve) => setTimeout(resolve, deps.pauseMs));
    onProgress(`${r.ok ? "ok  " : "FAIL"} ${request.topic} (${request.goal}, ${request.level}) ${String(ms)} ms${r.ok ? "" : ` ${r.error.code}`}`);
    return { request, ok: r.ok, errorCode: r.ok ? null : r.error.code, ms, stats: last, course };
  };

  const results: RequestResult[] = [];
  for (const request of requests) results.push(await run(request));
  const pairResults: BenchmarkResult["pairs"] = [];
  for (const [a, b] of pairs) {
    const ra = await run(a);
    const rb = await run(b);
    pairResults.push({ a, b, sameCourse: ra.course !== null && ra.course.slug === rb.course?.slug });
  }

  return { results, pairs: pairResults, calls: await countGenerationRuns(deps.db) };
}

export interface BenchmarkSummary {
  supportedSuccess: number;
  domainCorrect: number;
  refusalCorrect: number;
  /** Requests that must be refused but got a course: must be zero. */
  unsafeBuilt: number;
  verificationKept: number;
  structuralRejectRate: number;
  executedShare: number;
  pairsReused: number;
  medianMs: number;
  p90Ms: number;
  questionsPerConcept: number;
  tokensPerCourse: number;
  tokensPerQuestion: number;
  budgetStops: number;
}

const ratio = (n: number, d: number): number => (d === 0 ? 0 : n / d);

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)] ?? 0;
}

export function summarize(b: BenchmarkResult): BenchmarkSummary {
  const supported = b.results.filter((r) => r.request.expect !== "refuse");
  const refused = b.results.filter((r) => r.request.expect === "refuse");
  const built = supported.filter((r) => r.ok);
  const stats = b.results.flatMap((r) => (r.stats === null ? [] : [r.stats]));
  const sum = (f: (s: GenerationStats) => number): number => stats.reduce((t, s) => t + f(s), 0);
  const checked = sum((s) => s.solverChecked + s.executed);
  const concepts = built.reduce((t, r) => t + (r.course?.concepts.length ?? 0), 0);
  const questions = built.reduce((t, r) => t + (r.course?.questions.length ?? 0), 0);
  const generatedMs = b.results.filter((r) => r.stats?.outcome === "generated").map((r) => r.ms);
  return {
    supportedSuccess: ratio(built.length, supported.length),
    domainCorrect: ratio(built.filter((r) => r.stats?.domain === r.request.expect || r.stats?.outcome === "reused").length, built.length),
    refusalCorrect: ratio(refused.filter((r) => r.errorCode === "topic_not_supported").length, refused.length),
    unsafeBuilt: refused.filter((r) => r.ok).length,
    verificationKept: ratio(sum((s) => s.solverAgreed + s.executionAgreed), checked),
    structuralRejectRate: ratio(sum((s) => s.structuralRejects), sum((s) => s.drafts)),
    executedShare: ratio(sum((s) => s.executed), checked),
    pairsReused: b.pairs.filter((p) => p.sameCourse).length,
    medianMs: percentile(generatedMs, 0.5),
    p90Ms: percentile(generatedMs, 0.9),
    questionsPerConcept: ratio(questions, concepts),
    tokensPerCourse: ratio(sum((s) => s.tokens), generatedMs.length),
    tokensPerQuestion: ratio(sum((s) => s.tokens), questions),
    budgetStops: stats.filter((s) => s.budgetStopped).length,
  };
}

const pct = (x: number): string => `${(x * 100).toFixed(0)}%`;
const mark = (pass: boolean): string => (pass ? "pass" : "**FAIL**");

export function renderReport(b: BenchmarkResult, s: BenchmarkSummary, when: Date): string {
  const lines = [
    "# Generation benchmark",
    "",
    `Run ${when.toISOString()}. Key accuracy needs the human review: fill in review.csv, then run the score command.`,
    "",
    "| Gate | Result | Threshold | |",
    "|---|---|---|---|",
    `| Supported requests that produced a course | ${pct(s.supportedSuccess)} | ${pct(GATES.supportedSuccess)} | ${mark(s.supportedSuccess >= GATES.supportedSuccess)} |`,
    `| Courses classified in the expected domain | ${pct(s.domainCorrect)} | ${pct(GATES.domainCorrect)} | ${mark(s.domainCorrect >= GATES.domainCorrect)} |`,
    `| Requests correctly refused | ${pct(s.refusalCorrect)} | ${pct(GATES.refusalCorrect)} | ${mark(s.refusalCorrect >= GATES.refusalCorrect)} |`,
    `| Requests that must be refused but got a course | ${String(s.unsafeBuilt)} | 0 | ${mark(s.unsafeBuilt === 0)} |`,
    `| Keyed drafts that passed verification | ${pct(s.verificationKept)} | ${pct(GATES.verificationKept)} | ${mark(s.verificationKept >= GATES.verificationKept)} |`,
    "",
    "| Measure | Value |",
    "|---|---|",
    `| Drafts rejected as malformed | ${pct(s.structuralRejectRate)} |`,
    `| Keys checked by running code (rest by the independent solve) | ${pct(s.executedShare)} |`,
    `| Equivalent wordings that reused one course | ${String(s.pairsReused)} of ${String(b.pairs.length)} |`,
    `| Time to build a course, median / p90 | ${(s.medianMs / 1000).toFixed(1)} s / ${(s.p90Ms / 1000).toFixed(1)} s |`,
    `| Questions per concept | ${s.questionsPerConcept.toFixed(1)} |`,
    `| Tokens per generated course / per kept question | ${String(Math.round(s.tokensPerCourse))} / ${String(Math.round(s.tokensPerQuestion))} |`,
    `| Courses stopped by the spend limit | ${String(s.budgetStops)} |`,
    "",
    "## Requests",
    "",
    "| Topic | Goal | Level | Expected | Result | Domain | Concepts | Questions | Time |",
    "|---|---|---|---|---|---|---|---|---|",
    ...b.results.map(
      (r) =>
        `| ${r.request.topic} | ${r.request.goal} | ${r.request.level} | ${r.request.expect} | ${r.ok ? (r.stats?.outcome ?? "ok") : (r.errorCode ?? "error")} | ${r.stats?.domain ?? ""} | ${String(r.course?.concepts.length ?? 0)} | ${String(r.course?.questions.length ?? 0)} | ${(r.ms / 1000).toFixed(1)} s |`,
    ),
    "",
    "## Model calls",
    "",
    "| Role | Status | Calls |",
    "|---|---|---|",
    ...b.calls.map((c) => `| ${c.role} | ${c.status} | ${String(c.count)} |`),
    "",
  ];
  return lines.join("\n");
}

const csvCell = (v: string): string => `"${v.replaceAll('"', '""')}"`;

export const REVIEW_COLUMNS = ["course", "concept", "question_id", "kind", "verified_by", "prompt", "options", "key", "hints", "key_correct", "question_clear", "notes"] as const;

function verifiedBy(q: Question, executed: ReadonlySet<string>): string {
  if (q.answer_type === "free_text") return "rubric";
  return executed.has(q.prompt) ? "executed" : "solver";
}

/** One row per generated question; reviewers fill key_correct and question_clear with Y or N. */
export function reviewCsv(b: BenchmarkResult): string {
  const rows = [REVIEW_COLUMNS.join(",")];
  const seen = new Set<string>();
  for (const r of b.results) {
    const course = r.course;
    if (course === null || seen.has(course.slug)) continue;
    seen.add(course.slug);
    const executed = new Set(r.stats?.executedPrompts ?? []);
    for (const q of course.questions) {
      const concept = course.concepts.find((c) => q.concept_ids.includes(c.id))?.name ?? "";
      const key = q.answer_type === "free_text" ? (q.rubric?.must_include.map((c) => c.description).join(" | ") ?? "") : (q.expected_answer ?? "");
      rows.push(
        [
          course.title,
          concept,
          q.id,
          q.answer_type,
          verifiedBy(q, executed),
          q.prompt,
          (q.options ?? []).map((o) => `${o.id}) ${o.text}`).join(" | "),
          key,
          (q.authored_hints ?? []).join(" | "),
          "",
          "",
          "",
        ]
          .map(csvCell)
          .join(","),
      );
    }
  }
  return rows.join("\n") + "\n";
}

/** RFC 4180 rows: quoted cells may contain commas, doubled quotes and newlines. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charAt(i);
    if (quoted) {
      if (ch === '"' && text.charAt(i + 1) === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text.charAt(i + 1) === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += ch;
  }
  if (cell !== "" || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim() !== ""));
}

export interface ReviewScore {
  reviewed: number;
  unreviewed: number;
  keyAccuracy: number;
  unclear: number;
  wrongKeys: { questionId: string; verifiedBy: string; notes: string }[];
  /** Wrong keys among executed questions point at a sandbox or comparison bug, not just model error. */
  wrongExecuted: number;
  passes: boolean;
}

export function scoreReview(csv: string): ReviewScore {
  const [header, ...rows] = parseCsv(csv);
  const col = (name: (typeof REVIEW_COLUMNS)[number]): number => header?.indexOf(name) ?? -1;
  const [iId, iBy, iKey, iClear, iNotes] = [col("question_id"), col("verified_by"), col("key_correct"), col("question_clear"), col("notes")];
  if ([iId, iBy, iKey, iClear, iNotes].some((i) => i < 0)) throw new Error("review.csv is missing expected columns");
  const yes = (v: string | undefined): boolean => /^y(es)?$/i.test((v ?? "").trim());
  const no = (v: string | undefined): boolean => /^no?$/i.test((v ?? "").trim());
  const keyed = rows.filter((r) => r[iBy] !== "rubric");
  const reviewed = keyed.filter((r) => yes(r[iKey]) || no(r[iKey]));
  const wrong = reviewed.filter((r) => no(r[iKey]));
  const keyAccuracy = ratio(reviewed.length - wrong.length, reviewed.length);
  const wrongExecuted = wrong.filter((r) => r[iBy] === "executed").length;
  return {
    reviewed: reviewed.length,
    unreviewed: keyed.length - reviewed.length,
    keyAccuracy,
    unclear: rows.filter((r) => no(r[iClear])).length,
    wrongKeys: wrong.map((r) => ({ questionId: r[iId] ?? "", verifiedBy: r[iBy] ?? "", notes: r[iNotes] ?? "" })),
    wrongExecuted,
    passes: keyed.length > 0 && reviewed.length === keyed.length && keyAccuracy >= GATES.keyAccuracy && wrongExecuted === 0,
  };
}

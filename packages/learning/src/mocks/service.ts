import {
  allocateMock,
  daysUntilExam,
  gradeAnswer,
  keyCountsForMastery,
  mockPlan,
  mockReadiness,
  type MockCandidate,
  type MockConceptResult,
  type MockResult,
} from "@tutorio/core";
import {
  claimMockSubmission,
  createMock,
  dueMocks,
  finishMock,
  flagMockItem,
  getActiveMock,
  getMasteryRecord,
  getMock,
  getMockAttempt,
  getThinkingLevel,
  getPracticeItem,
  isEnrolledInModule,
  listExams,
  listModuleConcepts,
  listRetiredQuestionIds,
  listUserAttempts,
  listVisibleBlueprintItems,
  mockExam,
  pendingMockResults,
  saveMockResponse,
  type PracticeItem,
} from "@tutorio/db";
import { eq } from "drizzle-orm";
import { gradeFreeText } from "../content";
import { recordEvidenceAttempt } from "../evidence-attempts";
import { fail, ok } from "../env";
import type { Result, AttemptOutcome } from "../types";
import { moduleBlueprint } from "../blueprint";
import { paperEnv } from "../past-papers/env";
import type { PastPaperOptions } from "../past-papers/env";

const SECONDS_PER_ITEM = 67.5;
const MINIMUM_ITEMS = 10;
const MAXIMUM_ITEMS = 40;
const MARK_BUDGET = { maxCalls: 3, maxTokens: 30_000 } as const;

export interface MockService {
  start(
    userId: string,
    moduleId: string,
  ): Promise<Result<{
    mockId: string;
    itemCount: number;
    durationSec: number;
    deadlineAt: Date;
    resumed: boolean;
    shortage?: { total: number; byStatus: Record<string, number> };
  }>>;
  view(userId: string, mockId: string): Promise<Result<MockLiveView>>;
  saveAnswer(userId: string, mockId: string, position: number, response: string): Promise<Result<{ saved: true }>>;
  toggleFlag(userId: string, mockId: string, position: number, flagged: boolean): Promise<Result<{ saved: true }>>;
  submit(userId: string, mockId: string): Promise<Result<MockResults>>;
  results(userId: string, mockId: string): Promise<Result<MockResults>>;
  sweep(now: Date): Promise<number>;
}

export interface MockLiveView {
  exam: {
    id: string;
    moduleId: string;
    status: "in_progress" | "submitted";
    itemCount: number;
    durationSec: number;
    startedAt: Date;
    deadlineAt: Date;
  };
  items: {
    position: number;
    conceptId: string;
    marks: number;
    response: string | null;
    flagged: boolean;
    stem: string | null;
    prompt: string;
    answerType: string;
    options: { id: string; text: string }[] | null;
    unavailable: boolean;
  }[];
}

export type MockResults = MockResult;

/** The same eligibility rule guards selection, presentation, saving, and grading. */
function isEligibleMockItem(item: PracticeItem, expectedKeyVersion?: number): boolean {
  return item.source === "past_paper"
    && item.keyStatus === "verified"
    && !item.needsDiagram
    && !item.needsTag
    && keyCountsForMastery(item.keyStatus, item.keyClass)
    && (expectedKeyVersion === undefined || item.keyVersion === expectedKeyVersion);
}

export function createMockService(options: PastPaperOptions): MockService {
  const { db, now } = options;
  const env = paperEnv(options);

  async function liveItem(
    userId: string,
    mockId: string,
    position: number,
    retiredIds?: ReadonlySet<string>,
  ) {
    const storedMock = await getMock(db, userId, mockId);
    if (!storedMock) return null;

    const saved = storedMock.items.find((item) => item.position === position);
    if (!saved) return null;
    const item = await getPracticeItem(db, userId, saved.questionId);
    if (item === null || !isEligibleMockItem(item, saved.keyVersion)) return null;

    const retired = retiredIds ?? new Set(await listRetiredQuestionIds(db));
    if (retired.has(item.questionId)) return null;
    return { exam: storedMock, item, saved };
  }

  async function submitInner(
    userId: string,
    mockId: string,
    forced = false,
    claimed = false,
  ): Promise<Result<MockResults>> {
    let snapshot = await getMock(db, userId, mockId);
    if (!snapshot) return fail("not_found", "Mock not found");
    if (snapshot.exam.status === "submitted" && !claimed) {
      return snapshot.exam.result === null
        ? fail("conflict", "Your results are being prepared.")
        : ok(snapshot.exam.result);
    }
    if (now().getTime() < snapshot.exam.deadlineAt.getTime() && !forced) {
      return fail("invalid_action", "Submit the mock when you are ready, or wait until the timer ends.");
    }

    if (!claimed) {
      const won = await claimMockSubmission(db, mockId, now(), forced);
      if (!won) return fail("conflict", "Your mock has already been submitted.");
    }

    snapshot = await getMock(db, userId, mockId);
    if (!snapshot) return fail("not_found", "Mock not found");

    let score = 0;
    const maxScore = snapshot.items.reduce((sum, item) => sum + item.marks, 0);
    const perConcept = new Map<string, { score: number; maxScore: number }>();
    for (const item of snapshot.items) {
      const concept = perConcept.get(item.conceptId) ?? { score: 0, maxScore: 0 };
      concept.maxScore += item.marks;
      perConcept.set(item.conceptId, concept);
    }

    const retiredIds = new Set(await listRetiredQuestionIds(db));
    const thinkingLevel = await getThinkingLevel(db, userId);
    for (const saved of snapshot.items) {
      const response = saved.response;
      if (response === null || response.trim() === "") continue;

      const current = await liveItem(userId, mockId, saved.position, retiredIds);
      if (!current) continue;
      const { item } = current;
      const question = item.question;
      let outcome: AttemptOutcome = "insufficient_evidence";
      let gradedBy: "deterministic" | "llm" = "deterministic";
      let reasoningQuality: string | undefined;

      if (question.expected_answer !== undefined || question.rubric !== undefined) {
        if (question.answer_type !== "free_text") {
          const deterministic = await gradeAnswer(question, response, {
            mathChecker: env.mathChecker ?? null,
            codeExecutor: env.codeRunner,
          });
          if (deterministic.kind === "graded") outcome = deterministic.outcome;
        }
        if (question.answer_type === "free_text" || outcome === "insufficient_evidence") {
          const marked = await gradeFreeText(env, {
            userId,
            sessionId: null,
            budgetExceeded: false,
            thinkingLevel,
            spend: { tokens: 0, calls: 0, ...MARK_BUDGET },
          }, question, response, "exam", { recordOutput: false });
          outcome = marked.outcome;
          reasoningQuality = marked.reasoningQuality ?? undefined;
          gradedBy = "llm";
        }
      }

      const priorAttempt = await getMockAttempt(db, mockId, saved.position);
      if (priorAttempt) {
        outcome = priorAttempt.outcome;
        gradedBy = priorAttempt.gradedBy;
      } else {
        const recorded = await recordEvidenceAttempt(env, userId, {
          questionId: item.questionId,
          conceptId: saved.conceptId,
          response,
          outcome,
          gradedBy,
          mode: "mock",
          maxHintLevel: 0,
          expectedKeyVersion: saved.keyVersion,
          mockItem: { mockId, position: saved.position },
          ...(reasoningQuality === undefined ? {} : { reasoningQuality }),
        });
        if (!recorded.ok) {
          const concurrentAttempt = await getMockAttempt(db, mockId, saved.position);
          if (!concurrentAttempt) continue;
          outcome = concurrentAttempt.outcome;
          gradedBy = concurrentAttempt.gradedBy;
        }
      }

      const earned = outcome === "correct"
        ? saved.marks
        : outcome === "partially_correct" ? saved.marks / 2 : 0;
      score += earned;
      const concept = perConcept.get(saved.conceptId) ?? { score: 0, maxScore: 0 };
      concept.score += earned;
      perConcept.set(saved.conceptId, concept);
    }

    const topics = await listModuleConcepts(db, snapshot.exam.moduleId);
    const blueprint = snapshot.exam.blueprint as { concepts?: { conceptId: string; weight: number }[] };
    const masteryRows: MockConceptResult[] = [];
    for (const topic of topics) {
      const itemMarks = perConcept.get(topic.conceptId) ?? { score: 0, maxScore: 0 };
      const mastery = (await getMasteryRecord(db, userId, topic.conceptId))?.state ?? "UNKNOWN";
      masteryRows.push({
        conceptId: topic.conceptId,
        label: topic.name,
        markShare: blueprint.concepts?.find((concept) => concept.conceptId === topic.conceptId)?.weight ?? 0,
        score: itemMarks.score,
        maxScore: itemMarks.maxScore,
        mastery,
      });
    }

    const readiness = mockReadiness(masteryRows);
    const examDate = (await listExams(db, userId)).find((row) => row.exam.moduleId === snapshot.exam.moduleId)?.exam;
    const daysToExam = examDate === undefined ? null : daysUntilExam(examDate.examAt, now());
    const plan = mockPlan(readiness.concepts.map((concept) => ({
      conceptId: concept.conceptId,
      label: concept.label,
      weight: concept.weight,
      readiness: concept.readiness,
      mastery: masteryRows.find((row) => row.conceptId === concept.conceptId)?.mastery ?? "UNKNOWN",
    })), daysToExam);
    const submittedAt = snapshot.exam.submittedAt ?? now();
    const timeUsedSec = Math.floor((submittedAt.getTime() - snapshot.exam.startedAt.getTime()) / 1000);
    const result: MockResults = {
      score,
      maxScore,
      percentage: maxScore === 0 ? 0 : Math.round(score / maxScore * 100),
      timeUsedSec: Math.max(0, Math.min(snapshot.exam.durationSec, timeUsedSec)),
      readiness,
      plan,
    };
    await finishMock(db, mockId, { score, maxScore, result });
    return ok(result);
  }

  return {
    async start(userId, moduleId) {
      if (!(await isEnrolledInModule(db, userId, moduleId))) return fail("not_found", "Module not found.");

      const active = await getActiveMock(db, userId, moduleId);
      if (active) {
        if (now() < active.exam.deadlineAt) {
          return ok({
            mockId: active.exam.id,
            itemCount: active.exam.itemCount,
            durationSec: active.exam.durationSec,
            deadlineAt: active.exam.deadlineAt,
            resumed: true,
          });
        }
        await submitInner(userId, active.exam.id, true);
      }

      const concepts = await listModuleConcepts(db, moduleId);
      if (concepts.length === 0) return fail("not_found", "Module not found.");

      const blueprint = await moduleBlueprint(db, userId, moduleId);
      const appearances = await listVisibleBlueprintItems(db, userId, moduleId);
      const attempts = await listUserAttempts(db, userId);
      const lastSeen = new Map<string, number>();
      for (const attempt of attempts) {
        if (!lastSeen.has(attempt.questionId)) lastSeen.set(attempt.questionId, attempt.createdAt.getTime());
      }

      const retiredIds = new Set(await listRetiredQuestionIds(db));
      const questionIds = [...new Set(appearances.map((item) => item.questionId))];
      const byStatus: Record<string, number> = {
        unverified: 0,
        proposed: 0,
        disputed: 0,
        diagram: 0,
        needs_tag: 0,
        eligible: 0,
      };
      const availableItems = new Map<string, PracticeItem>();
      for (const questionId of questionIds) {
        const item = await getPracticeItem(db, userId, questionId);
        if (!item || item.source !== "past_paper" || retiredIds.has(item.questionId)) continue;
        if (item.keyStatus !== "verified") {
          const status = item.keyStatus ?? "unverified";
          byStatus[status] = (byStatus[status] ?? 0) + 1;
          continue;
        }
        if (item.needsDiagram) {
          byStatus.diagram = (byStatus.diagram ?? 0) + 1;
          continue;
        }
        if (item.needsTag) {
          byStatus.needs_tag = (byStatus.needs_tag ?? 0) + 1;
          continue;
        }
        if (!isEligibleMockItem(item)) {
          byStatus.unverified = (byStatus.unverified ?? 0) + 1;
          continue;
        }
        availableItems.set(questionId, item);
        byStatus.eligible = (byStatus.eligible ?? 0) + 1;
      }

      const weights = new Map(blueprint.concepts.map((concept) => [concept.conceptId, concept.weight]));
      const candidates: MockCandidate[] = [];
      for (const item of availableItems.values()) {
        const conceptId = [...item.question.concept_ids]
          .filter((id) => weights.has(id))
          .sort((a, b) => (weights.get(b) ?? 0) - (weights.get(a) ?? 0) || a.localeCompare(b))[0];
        if (conceptId !== undefined) {
          candidates.push({
            questionId: item.questionId,
            conceptId,
            marks: item.marks ?? 1,
            lastSeenAt: lastSeen.get(item.questionId) ?? null,
          });
        }
      }

      const picked = allocateMock(
        blueprint.concepts.map((concept) => ({ conceptId: concept.conceptId, weight: concept.weight })),
        candidates,
        MAXIMUM_ITEMS,
      );
      if (picked.length < MINIMUM_ITEMS) {
        return ok({
          mockId: "",
          itemCount: 0,
          durationSec: 0,
          deadlineAt: now(),
          resumed: false,
          shortage: { total: picked.length, byStatus },
        });
      }

      const selected = [...new Map(picked.map((item) => [item.questionId, item])).values()];
      const startedAt = now();
      const durationSec = Math.ceil(selected.length * SECONDS_PER_ITEM / 60) * 60;
      const mockId = await createMock(db, {
        userId,
        moduleId,
        startedAt,
        deadlineAt: new Date(startedAt.getTime() + durationSec * 1000),
        durationSec,
        blueprint: { ...blueprint, selectedCount: selected.length },
        items: selected.map((item) => ({
          questionId: item.questionId,
          conceptId: item.conceptId,
          marks: item.marks,
          keyVersion: availableItems.get(item.questionId)?.keyVersion ?? 0,
        })),
      });
      if (mockId === null) return fail("conflict", "Could not start the mock. Try again.");

      const created = await getMock(db, userId, mockId);
      if (!created) return fail("conflict", "Could not start the mock. Try again.");
      return ok({
        mockId,
        itemCount: created.exam.itemCount,
        durationSec: created.exam.durationSec,
        deadlineAt: created.exam.deadlineAt,
        resumed: false,
      });
    },

    async view(userId, mockId) {
      const storedMock = await getMock(db, userId, mockId);
      if (!storedMock) return fail("not_found", "Mock not found");
      if (storedMock.exam.status === "in_progress" && now() >= storedMock.exam.deadlineAt) {
        await submitInner(userId, mockId, true);
        return fail("invalid_action", "The mock has been submitted. Results are being prepared.");
      }

      const retiredIds = new Set(await listRetiredQuestionIds(db));
      const items: MockLiveView["items"] = [];
      for (const saved of storedMock.items) {
        const item = await getPracticeItem(db, userId, saved.questionId);
        const available = item !== null
          && isEligibleMockItem(item, saved.keyVersion)
          && !retiredIds.has(saved.questionId);
        items.push({
          position: saved.position,
          conceptId: saved.conceptId,
          marks: saved.marks,
          response: saved.response,
          flagged: saved.flagged,
          stem: available ? item.stem : null,
          prompt: available ? item.ownPrompt : "This question is no longer available. Its saved answer will not be marked.",
          answerType: available ? item.question.answer_type : "free_text",
          options: available ? item.question.options?.map(({ id, text }) => ({ id, text })) ?? null : null,
          unavailable: !available,
        });
      }
      return ok({
        exam: {
          id: storedMock.exam.id,
          moduleId: storedMock.exam.moduleId,
          status: storedMock.exam.status,
          itemCount: storedMock.exam.itemCount,
          durationSec: storedMock.exam.durationSec,
          startedAt: storedMock.exam.startedAt,
          deadlineAt: storedMock.exam.deadlineAt,
        },
        items,
      });
    },

    async saveAnswer(userId, mockId, position, response) {
      if (response.length > 4000) return fail("invalid_input", "The answer is too long.");
      const current = await liveItem(userId, mockId, position);
      if (!current) return fail("not_found", "Question not found");
      if (current.exam.exam.status !== "in_progress" || now() >= current.exam.exam.deadlineAt) {
        await submitInner(userId, mockId, true);
        return fail("invalid_action", "Time is up. Your saved answers have been submitted.");
      }
      const saved = await saveMockResponse(db, { userId, mockId, position, response: response.trim(), now });
      if (!saved) return fail("invalid_action", "Time is up. Your saved answers have been submitted.");
      return ok({ saved: true });
    },

    async toggleFlag(userId, mockId, position, flagged) {
      const current = await liveItem(userId, mockId, position);
      if (!current) return fail("not_found", "Question not found");
      if (now() >= current.exam.exam.deadlineAt) {
        await submitInner(userId, mockId, true);
        return fail("invalid_action", "Time is up. Your saved answers have been submitted.");
      }
      const saved = await flagMockItem(db, { userId, mockId, position, flagged, now });
      if (!saved) return fail("invalid_action", "Time is up. Your saved answers have been submitted.");
      return ok({ saved: true });
    },

    submit(userId, mockId) {
      return submitInner(userId, mockId, true);
    },

    async results(userId, mockId) {
      const storedMock = await getMock(db, userId, mockId);
      if (!storedMock) return fail("not_found", "Mock not found");
      if (storedMock.exam.status !== "submitted") return fail("invalid_action", "Submit the mock before viewing results.");
      if (storedMock.exam.result === null) {
        return fail("invalid_action", "Your answers are being marked. Results will appear here when marking is complete.");
      }
      return ok(storedMock.exam.result);
    },

    async sweep(at) {
      let completed = 0;
      for (const due of await dueMocks(db, at)) {
        const [storedMock] = await db.select().from(mockExam).where(eq(mockExam.id, due.id));
        if (!storedMock) continue;
        const claimed = await claimMockSubmission(db, due.id, at);
        if (claimed && (await submitInner(storedMock.userId, due.id, true, true)).ok) completed += 1;
      }
      for (const pending of await pendingMockResults(db)) {
        if ((await submitInner(pending.userId, pending.id, true, true)).ok) completed += 1;
      }
      return completed;
    },
  };
}

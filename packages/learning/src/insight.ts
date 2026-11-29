import {
  daysUntil,
  estimateLearner,
  evidenceSentence,
  explainNextAction,
  remainingGaps,
  summarizeEvidence,
  type Curriculum,
  type MasteryState,
  type NextAction,
} from "@tutorio/core";
import {
  getCourse,
  getSession,
  getStudyNote,
  listMasteryAttempts,
  listMasteryEvents,
  listMasteryEventsSince,
  listMasteryRecords,
  listSessions,
  listStudentMisconceptions,
  listUserAttempts,
} from "@tutorio/db";
import { conceptOf } from "./content";
import { fail, ok, type Env } from "./env";
import { listExcludedIds, masteryMap, recommend, reviewableConcepts, seenQuestions, type MasteryMap } from "./progress";
import type { ConceptMasteryView, ConceptStatus, CourseConcept, CourseDetail, Result, SessionSummary } from "./types";

const DONE: readonly MasteryState[] = ["PROFICIENT", "MASTERED"];
// Same notion as the next-action policy: a prerequisite that is only introduced (or slipped) still blocks.
const SOLID_ENOUGH: readonly MasteryState[] = ["DEVELOPING", "PROFICIENT", "MASTERED"];
const RECENT_ANSWERS = 8;

const isOpenSession = (status: string): boolean => status !== "COMPLETED";

/**
 * The course-level next step: a due review first (reviews come before new material), then the policy's pick for
 * the earliest concept that is not yet proficient, which looks at that concept's prerequisites itself.
 */
function courseNextStep(curriculum: Curriculum, mastery: MasteryMap, due: readonly string[]): NextAction {
  const first = due[0];
  if (first !== undefined) return { action: "review", concept_id: first, reason: `${first} is due for review` };
  const open = curriculum.concepts.find((c) => !DONE.includes(mastery[c.id] ?? "UNKNOWN"));
  const target = open ?? curriculum.concepts.at(-1);
  if (target === undefined) throw new Error("curriculum has no concepts");
  return recommend(curriculum, target.id, mastery, []);
}

async function loadCourse(env: Env, userId: string, courseId: string) {
  const course = await getCourse(env.db, userId, courseId);
  if (course === null) return null;
  const curriculum = await env.curriculum(course.curriculumSlug);
  return curriculum === null ? null : { course, curriculum };
}

/** Due reviews for one curriculum, in the order their schedules came due. */
async function dueFor(env: Env, userId: string, curriculum: Curriculum): Promise<string[]> {
  const retired = new Set(await listExcludedIds(env.db));
  return reviewableConcepts(env.db, userId, env.now(), curriculum, await seenQuestions(env.db, userId), retired);
}

export async function courseDetailView(env: Env, userId: string, courseId: string): Promise<CourseDetail | null> {
  const loaded = await loadCourse(env, userId, courseId);
  if (loaded === null) return null;
  const { course, curriculum } = loaded;
  const records = await listMasteryRecords(env.db, userId);
  const mastery = await masteryMap(env.db, userId);
  const due = await dueFor(env, userId, curriculum);
  const sessions = (await listSessions(env.db, userId)).filter((s) => s.courseId === courseId && isOpenSession(s.state.status));
  const stateOf = (id: string): MasteryState => mastery[id] ?? "UNKNOWN";
  const nameOf = (id: string): string => conceptOf(curriculum, id)?.name ?? id;

  const concepts: CourseConcept[] = [];
  for (const c of curriculum.concepts) {
    const state = stateOf(c.id);
    const blockedBy = c.prerequisite_concept_ids.filter((p) => !SOLID_ENOUGH.includes(stateOf(p))).map(nameOf);
    const open = sessions.find((s) => s.targetConceptId === c.id && s.state.mode !== "review");
    const status: ConceptStatus = due.includes(c.id)
      ? "due_review"
      : DONE.includes(state)
        ? "done"
        : open !== undefined
          ? "in_progress"
          : blockedBy.length > 0
            ? "needs_prerequisite"
            : "ready";
    const attempts = await listMasteryAttempts(env.db, userId, c.id);
    concepts.push({
      conceptId: c.id,
      name: c.name,
      description: c.description,
      state,
      status,
      blockedBy,
      prerequisites: c.prerequisite_concept_ids.map(nameOf),
      evidenceSentence: evidenceSentence(summarizeEvidence(attempts)),
      nextReviewAt: records.find((r) => r.conceptId === c.id)?.nextReviewAt?.toISOString() ?? null,
      sessionId: open?.id ?? null,
      strength: estimateLearner(attempts, env.now().toISOString()).shownStrength,
    });
  }

  const rec = courseNextStep(curriculum, mastery, due);
  const queue = [
    ...due,
    ...concepts.filter((c) => c.status !== "done" && c.status !== "due_review").map((c) => c.conceptId),
  ];
  const resumable = sessions[0];
  const now = env.now().toISOString();
  return {
    courseId,
    title: course.curriculumTitle,
    level: course.course.level,
    targetDate: course.course.targetDate?.toISOString() ?? null,
    daysToTarget: course.course.targetDate === null ? null : daysUntil(course.course.targetDate.toISOString(), now),
    proficientCount: concepts.filter((c) => DONE.includes(c.state)).length,
    totalCount: concepts.length,
    concepts,
    recommended: { action: rec.action, conceptId: rec.concept_id, conceptName: nameOf(rec.concept_id), reason: explainNextAction(curriculum, rec, mastery) },
    dueReviews: due.map((id) => ({ conceptId: id, name: nameOf(id) })),
    queue,
    resumable:
      resumable === undefined
        ? null
        : {
            sessionId: resumable.id,
            conceptName: nameOf(resumable.state.concept_id),
            status: resumable.state.status,
            mode: resumable.state.mode === "review" ? "review" : "learning",
          },
  };
}

export async function conceptMasteryView(env: Env, userId: string, courseId: string, conceptId: string): Promise<Result<ConceptMasteryView>> {
  const loaded = await loadCourse(env, userId, courseId);
  if (loaded === null) return fail("not_found", "course not found");
  const { course, curriculum } = loaded;
  const concept = conceptOf(curriculum, conceptId);
  if (concept === null) return fail("not_found", "concept not found");

  const records = await listMasteryRecords(env.db, userId);
  const record = records.find((r) => r.conceptId === conceptId);
  const state: MasteryState = record?.state ?? "UNKNOWN";
  const attempts = await listMasteryAttempts(env.db, userId, conceptId);
  const summary = summarizeEvidence(attempts);
  const nextReviewAt = record?.nextReviewAt?.toISOString() ?? null;
  const last = (await listMasteryEvents(env.db, userId, conceptId)).at(-1);
  const misconceptions = (await listStudentMisconceptions(env.db, userId)).filter((m) => m.conceptId === conceptId);
  const recent = (await listUserAttempts(env.db, userId)).filter((a) => a.conceptId === conceptId).slice(0, RECENT_ANSWERS);
  const sessions = (await listSessions(env.db, userId)).filter(
    (s) => s.courseId === courseId && isOpenSession(s.state.status) && s.state.mode !== "review" && (s.targetConceptId === conceptId || s.state.concept_id === conceptId),
  );
  return ok({
    courseId,
    courseTitle: course.curriculumTitle,
    conceptId,
    name: concept.name,
    description: concept.description,
    state,
    evidenceSummary: summary,
    evidenceSentence: evidenceSentence(summary),
    remaining: remainingGaps({ state, attempts, nextReviewAt }),
    lastChange: last === undefined ? null : { rule: last.rule, fromState: last.fromState, toState: last.toState, at: last.createdAt.toISOString() },
    nextReviewAt,
    reviewDue: nextReviewAt !== null && DONE.includes(state) && Date.parse(nextReviewAt) <= env.now().getTime(),
    misconceptions: misconceptions.map((m) => ({ id: m.misconceptionTypeId, description: m.description, status: m.status, seen: m.evidenceCount })),
    prerequisites: concept.prerequisite_concept_ids.map((id) => ({
      conceptId: id,
      name: conceptOf(curriculum, id)?.name ?? id,
      state: records.find((r) => r.conceptId === id)?.state ?? "UNKNOWN",
    })),
    recent: recent.map((a) => ({
      attemptId: a.id,
      outcome: a.outcome,
      maxHintLevel: a.maxHintLevel,
      isTransfer: a.isTransfer,
      createdAt: a.createdAt.toISOString(),
    })),
    hasNotes: (await getStudyNote(env.db, userId, conceptId, courseId)) !== null,
    sessionId: sessions[0]?.id ?? null,
  });
}

export async function sessionSummaryView(env: Env, userId: string, sessionId: string): Promise<Result<SessionSummary>> {
  const stored = await getSession(env.db, userId, sessionId);
  if (stored === null) return fail("not_found", "session not found");
  const loaded = await loadCourse(env, userId, stored.courseId);
  if (loaded === null) return fail("not_found", "course not found");
  const { course, curriculum } = loaded;
  const nameOf = (id: string): string => conceptOf(curriculum, id)?.name ?? id;

  const answers = (await listUserAttempts(env.db, userId)).filter((a) => a.sessionId === sessionId && a.outcome !== "insufficient_evidence");
  const inCourse = new Set(curriculum.concepts.map((c) => c.id));
  const events = (await listMasteryEventsSince(env.db, userId, stored.startedAt)).filter((e) => inCourse.has(e.conceptId));
  // One line per concept: where it started in this session and where it ended, so a bounce is not reported as progress.
  const moved: SessionSummary["moved"] = [];
  for (const id of new Set(events.map((e) => e.conceptId))) {
    const mine = events.filter((e) => e.conceptId === id);
    const from = mine[0]?.fromState;
    const to = mine.at(-1)?.toState;
    if (from !== undefined && to !== undefined && from !== to) moved.push({ conceptId: id, name: nameOf(id), fromState: from, toState: to });
  }

  const mastery = await masteryMap(env.db, userId);
  const stillWeak: SessionSummary["stillWeak"] = [];
  for (const c of curriculum.concepts) {
    const state = mastery[c.id] ?? "UNKNOWN";
    if (state !== "DEVELOPING" && state !== "REGRESSED") continue;
    const attempts = await listMasteryAttempts(env.db, userId, c.id);
    stillWeak.push({ conceptId: c.id, name: c.name, state, why: remainingGaps({ state, attempts })[0] ?? "More practice will firm this up." });
  }

  const due = await dueFor(env, userId, curriculum);
  const rec = courseNextStep(curriculum, mastery, due);
  return ok({
    sessionId,
    courseId: stored.courseId,
    courseTitle: course.curriculumTitle,
    mode: stored.state.mode === "review" ? "review" : "learning",
    status: stored.state.status,
    startedAt: stored.startedAt.toISOString(),
    answered: answers.length,
    correct: answers.filter((a) => a.outcome === "correct").length,
    helped: answers.filter((a) => a.maxHintLevel > 1).length,
    moved,
    stillWeak,
    next: { action: rec.action, conceptId: rec.concept_id, conceptName: nameOf(rec.concept_id), reason: explainNextAction(curriculum, rec, mastery) },
    resumable: isOpenSession(stored.state.status),
    courseComplete: curriculum.concepts.every((c) => ["PROFICIENT", "MASTERED"].includes(mastery[c.id] ?? "UNKNOWN")),
  });
}

import { and, asc, eq, inArray, isNotNull, isNull, or, sql, type SQL } from "drizzle-orm";
import { keyCountsForMastery, type Question } from "@tutorio/core";
import type { Db } from "../client";
import { course, moduleEnrolment, question } from "../schema";
import { pastQuestion, pastQuestionContribution, questionStem } from "../schema/past-questions";
import { EXTRACTED_SOURCES, toCoreQuestion } from "./curriculum";

/**
 * Past-paper and assignment items (E-006 creates this file with the visibility helpers; E-005 owns it in wave 2).
 *
 * Who can see an extracted item (D-14, D-21, `12` section 5). It must be confirmed, not scrubbed and not an alias, and:
 * - the student holds an active contribution to it (their own paper or assignment), or
 * - it is a past-paper item someone has shared (an active shared contribution, or a reviewer pinned a row that was
 *   shared) and the student is enrolled in its module. Assignment items are never shared.
 */
function visibleTo(userId: string): SQL {
  const own = sql`exists (select 1 from ${pastQuestionContribution} where ${pastQuestionContribution.questionId} = ${pastQuestion.questionId} and ${pastQuestionContribution.userId} = ${userId} and ${pastQuestionContribution.withdrawnAt} is null)`;
  const shared = sql`exists (select 1 from ${pastQuestionContribution} where ${pastQuestionContribution.questionId} = ${pastQuestion.questionId} and ${pastQuestionContribution.sharedAt} is not null and (${pastQuestionContribution.withdrawnAt} is null or ${pastQuestion.pinnedShared}))`;
  const enrolled = sql`exists (select 1 from ${moduleEnrolment} where ${moduleEnrolment.userId} = ${userId} and ${moduleEnrolment.moduleId} = ${pastQuestion.moduleId})`;
  const sharedVisible = and(eq(pastQuestion.sourceKind, "past_paper"), shared, enrolled);
  return and(isNotNull(pastQuestion.confirmedAt), isNull(pastQuestion.scrubbedAt), isNull(pastQuestion.aliasOf), or(own, sharedVisible)) as SQL;
}

/**
 * The extracted items of a curriculum this student can see, in core shape, for merging into their copy of the
 * curriculum (never into the shared cache). A shared stem is put in front of the prompt. With `countingOnly`, only
 * items whose key counts for mastery and that can be answered without a picture or a missing concept tag.
 */
export async function listVisibleExtraQuestions(db: Db, userId: string, curriculumId: string, opts: { countingOnly?: boolean } = {}): Promise<Question[]> {
  const rows = await db
    .select({ q: question, keyClass: pastQuestion.keyClass, needsDiagram: pastQuestion.needsDiagram, needsTag: pastQuestion.needsTag, stem: questionStem.text })
    .from(pastQuestion)
    .innerJoin(question, eq(question.id, pastQuestion.questionId))
    .leftJoin(questionStem, eq(questionStem.id, pastQuestion.stemId))
    .where(and(eq(question.curriculumId, curriculumId), inArray(question.source, [...EXTRACTED_SOURCES]), visibleTo(userId)))
    .orderBy(asc(question.position), asc(question.id));
  return rows
    .filter((r) => r.q.conceptIds.length > 0)
    .filter((r) => opts.countingOnly !== true || (!r.needsDiagram && !r.needsTag && keyCountsForMastery(r.q.keyStatus, r.keyClass)))
    .map((r) => toCoreQuestion(r.q, { keyClass: r.keyClass, stem: r.stem }));
}

/**
 * Whether the student may see (and so answer or report) a question. Extracted items follow `visibleTo`; an authored
 * or generated question is visible when the student has a course on its curriculum.
 */
export async function canSeeQuestion(db: Db, userId: string, questionId: string): Promise<boolean> {
  const [q] = await db.select({ source: question.source, curriculumId: question.curriculumId }).from(question).where(eq(question.id, questionId));
  if (q === undefined) return false;
  if ((EXTRACTED_SOURCES as readonly string[]).includes(q.source)) {
    const [row] = await db
      .select({ id: pastQuestion.questionId })
      .from(pastQuestion)
      .where(and(eq(pastQuestion.questionId, questionId), visibleTo(userId)));
    return row !== undefined;
  }
  const [owned] = await db
    .select({ id: course.id })
    .from(course)
    .where(and(eq(course.userId, userId), eq(course.curriculumId, q.curriculumId)))
    .limit(1);
  return owned !== undefined;
}

import { and, asc, eq, inArray, max, notInArray, sql } from "drizzle-orm";
import type { Concept, Curriculum, MisconceptionType, Question } from "@tutorio/core";
import type { Db } from "../client";
import { concept, conceptPrerequisite, curriculum, curriculumAlias, misconceptionType, question, questionTemplate, retiredQuestion } from "../schema";
import { questionLanguageTag } from "../schema/languages";

/** Idempotent: re-seeding replaces the curriculum's content in place, in one transaction. */
export async function seedCurriculum(db: Db, c: Curriculum): Promise<void> {
  await db.transaction(async (tx) => {
    await tx
      .insert(curriculum)
      .values({ id: c.id, slug: c.slug, title: c.title, version: c.version, status: c.status })
      .onConflictDoUpdate({ target: curriculum.id, set: { slug: c.slug, title: c.title, version: c.version, status: c.status } });
    await writeContent(tx, c);
  });
}

/**
 * Stores a generated course unless one with the same slug already exists, in one transaction. Returns false
 * when another request stored it first; that course then wins, so students never see content swapped under them.
 */
export async function createCurriculumIfAbsent(db: Db, c: Curriculum, createdBy: string, ownerUserId: string | null = null): Promise<boolean> {
  return db.transaction(async (tx) => {
    const inserted = await tx
      .insert(curriculum)
      .values({ id: c.id, slug: c.slug, title: c.title, version: c.version, status: c.status, generation: c.generation ?? null, createdBy, ownerUserId })
      .onConflictDoNothing()
      .returning({ id: curriculum.id });
    if (inserted.length === 0) return false;
    await writeContent(tx, c);
    return true;
  });
}

export async function findCurriculumSlugByAlias(db: Db, key: string): Promise<string | null> {
  const [row] = await db
    .select({ slug: curriculum.slug })
    .from(curriculumAlias)
    .innerJoin(curriculum, eq(curriculum.id, curriculumAlias.curriculumId))
    .where(eq(curriculumAlias.key, key));
  return row?.slug ?? null;
}

/** First alias wins: a key already pointing at a course keeps pointing there. */
export async function addCurriculumAliases(db: Db, curriculumId: string, keys: readonly string[]): Promise<void> {
  const unique = [...new Set(keys)];
  if (unique.length === 0) return;
  await db
    .insert(curriculumAlias)
    .values(unique.map((key) => ({ key, curriculumId })))
    .onConflictDoNothing();
}

function questionRow(curriculumId: string, q: Question, position: number) {
  return {
    curriculumId,
    conceptIds: q.concept_ids,
    variantGroup: q.variant_group,
    difficulty: q.difficulty,
    answerType: q.answer_type,
    prompt: q.prompt,
    options: q.options ?? null,
    expectedAnswer: q.expected_answer ?? null,
    rubric: q.rubric ?? null,
    authoredHints: q.authored_hints ?? null,
    isTransfer: q.is_transfer,
    source: q.source,
    verificationTier: q.verification_tier ?? "unverified",
    templateId: q.template_id ?? null,
    params: q.params ?? null,
    grading: q.grading ?? null,
    language: q.language ?? "python",
    codeInput: q.code_input ?? null,
    codeFiles: q.code_files ?? null,
    position,
  };
}

/** Adds questions to an existing course after its current ones; existing ids are left untouched. */
export async function appendQuestions(db: Db, curriculumId: string, questions: readonly Question[]): Promise<number> {
  if (questions.length === 0) return 0;
  return db.transaction(async (tx) => {
    const [last] = await tx
      .select({ position: max(question.position) })
      .from(question)
      .where(eq(question.curriculumId, curriculumId));
    const start = (last?.position ?? -1) + 1;
    const inserted = await tx
      .insert(question)
      .values(questions.map((q, i) => ({ id: q.id, ...questionRow(curriculumId, q, start + i) })))
      .onConflictDoNothing()
      .returning({ id: question.id });
    const insertedIds = new Set(inserted.map((q) => q.id));
    const languageTags = questions.flatMap((q) => q.language_tag === undefined || !insertedIds.has(q.id) ? [] : [{ questionId: q.id, tag: q.language_tag }]);
    if (languageTags.length > 0) await tx.insert(questionLanguageTag).values(languageTags);
    return inserted.length;
  });
}

async function writeContent(tx: Db, c: Curriculum): Promise<void> {
  for (const [position, k] of c.concepts.entries()) {
    const row = { curriculumId: c.id, name: k.name, description: k.description, difficulty: k.difficulty, position };
    await tx.insert(concept).values({ id: k.id, ...row }).onConflictDoUpdate({ target: concept.id, set: row });
  }
  for (const k of c.concepts) {
    await tx.delete(conceptPrerequisite).where(eq(conceptPrerequisite.conceptId, k.id));
    if (k.prerequisite_concept_ids.length > 0) {
      await tx.insert(conceptPrerequisite).values(
        k.prerequisite_concept_ids.map((prerequisiteId, position) => ({ conceptId: k.id, prerequisiteId, position })),
      );
    }
  }
  for (const [position, m] of c.misconceptions.entries()) {
    const row = { conceptId: m.concept_id, description: m.description, indicators: m.indicators, position };
    await tx.insert(misconceptionType).values({ id: m.id, ...row }).onConflictDoUpdate({ target: misconceptionType.id, set: row });
  }
  // Upsert in place so content edits keep question ids that student attempts reference.
  for (const [position, q] of c.questions.entries()) {
    const row = questionRow(c.id, q, position);
    // Use the current row under the upsert lock, including a verification committed while the seed was running.
    const humanVerified = sql`${question.source} = 'authored' and ${question.keyStatus} = 'verified' and ${question.keyRule} = 'human.verify'`;
    await tx.insert(question).values({ id: q.id, ...row }).onConflictDoUpdate({
      target: question.id,
      set: {
        ...row,
        expectedAnswer: sql`case when ${humanVerified} then ${question.expectedAnswer} else excluded.expected_answer end`,
        rubric: sql`case when ${humanVerified} then ${question.rubric} else excluded.rubric end`,
        grading: sql`case when ${humanVerified} then ${question.grading} else excluded.grading end`,
      },
    });
  }

  // Removed content is deleted last. Student rows reference it without cascade, so removing
  // a question or concept that has attempts fails loudly rather than orphaning evidence.
  const keepQuestions = new Set(c.questions.map((x) => x.id));
  // Past and assignment items (D-14) are never part of the shared copy, so a re-seed must not treat them as removed.
  const staleQuestions = (await tx.select({ id: question.id }).from(question).where(and(eq(question.curriculumId, c.id), notInArray(question.source, [...EXTRACTED_SOURCES]))))
    .map((x) => x.id)
    .filter((id) => !keepQuestions.has(id));
  if (staleQuestions.length > 0) await tx.delete(question).where(inArray(question.id, staleQuestions));
  const keepConcepts = new Set(c.concepts.map((x) => x.id));
  const staleConcepts = (await tx.select({ id: concept.id }).from(concept).where(eq(concept.curriculumId, c.id)))
    .map((x) => x.id)
    .filter((id) => !keepConcepts.has(id));
  if (staleConcepts.length > 0) await tx.delete(concept).where(inArray(concept.id, staleConcepts));
}

/** Question sources that are extracted items (D-14): stored in a module curriculum, never loaded with it. */
export const EXTRACTED_SOURCES = ["past_paper", "assignment"] as const;

export function isExtractedQuestionSource(source: Question["source"]): boolean {
  return source === "past_paper" || source === "assignment";
}

const SOURCES: readonly Question["source"][] = ["authored", "generated", "past_paper", "assignment"];

/** A stored question in core shape. Key fields appear only when set, so legacy questions look exactly as before D-10. */
export function toCoreQuestion(r: typeof question.$inferSelect, extra: { keyClass?: Question["key_class"]; stem?: string | null } = {}): Question {
  const source = SOURCES.find((s) => s === r.source) ?? "authored";
  return {
    id: r.id,
    concept_ids: r.conceptIds,
    variant_group: r.variantGroup,
    difficulty: r.difficulty,
    answer_type: r.answerType,
    prompt: extra.stem != null && extra.stem !== "" ? `${extra.stem}\n\n${r.prompt}` : r.prompt,
    ...(r.options !== null && { options: r.options }),
    ...(r.expectedAnswer !== null && { expected_answer: r.expectedAnswer }),
    ...(r.rubric !== null && { rubric: r.rubric }),
    ...(r.authoredHints !== null && { authored_hints: r.authoredHints }),
    is_transfer: r.isTransfer,
    source,
    ...(r.verificationTier !== "unverified" && { verification_tier: r.verificationTier }),
    ...(r.grading !== null && { grading: r.grading }),
    ...(r.templateId !== null && { template_id: r.templateId }),
    ...(r.params !== null && { params: r.params }),
    ...(r.language !== "python" && { language: r.language }),
    ...(r.codeInput !== null && { code_input: r.codeInput }),
    ...(r.codeFiles !== null && { code_files: r.codeFiles }),
    ...(r.keyStatus !== null && { key_status: r.keyStatus }),
    ...(extra.keyClass !== undefined && { key_class: extra.keyClass }),
  };
}

/** Live grading fields for a question served from the shared curriculum cache. */
export async function getLegacyGradingKey(db: Db, curriculumId: string, questionId: string, lock = false) {
  const match = and(eq(question.id, questionId), eq(question.curriculumId, curriculumId), notInArray(question.source, [...EXTRACTED_SOURCES]));
  // Take the lock in a separate statement so a concurrent retirement is visible to the subsequent read.
  if (lock) await db.select({ id: question.id }).from(question).where(match).for("no key update");
  const [row] = await db.select({
    expectedAnswer: question.expectedAnswer,
    rubric: question.rubric,
    status: question.keyStatus,
    version: question.keyVersion,
    retiredId: retiredQuestion.questionId,
    templateStatus: questionTemplate.status,
  }).from(question)
    .leftJoin(retiredQuestion, eq(retiredQuestion.questionId, question.id))
    .leftJoin(questionTemplate, eq(questionTemplate.id, question.templateId))
    .where(match);
  return row ?? null;
}

/** The shared copy of a curriculum: its concepts and its own questions, without past or assignment items (D-14). */
export async function loadCurriculum(db: Db, slug: string): Promise<Curriculum | null> {
  const [cur] = await db.select().from(curriculum).where(eq(curriculum.slug, slug));
  if (cur === undefined) return null;

  const conceptRows = await db.select().from(concept).where(eq(concept.curriculumId, cur.id)).orderBy(asc(concept.position));
  const conceptIds = conceptRows.map((r) => r.id);
  const prereqRows =
    conceptIds.length === 0
      ? []
      : await db.select().from(conceptPrerequisite).where(inArray(conceptPrerequisite.conceptId, conceptIds)).orderBy(asc(conceptPrerequisite.position));
  const questionRows = await db
    .select()
    .from(question)
    .where(and(eq(question.curriculumId, cur.id), notInArray(question.source, [...EXTRACTED_SOURCES])))
    .orderBy(asc(question.position));
  const misRows =
    conceptIds.length === 0
      ? []
      : await db.select().from(misconceptionType).where(inArray(misconceptionType.conceptId, conceptIds)).orderBy(asc(misconceptionType.position));

  const concepts: Concept[] = conceptRows.map((r) => ({
    id: r.id,
    curriculum_id: r.curriculumId,
    name: r.name,
    description: r.description,
    prerequisite_concept_ids: prereqRows.filter((p) => p.conceptId === r.id).map((p) => p.prerequisiteId),
    difficulty: r.difficulty,
  }));
  const tagRows = questionRows.length === 0 ? [] : await db.select().from(questionLanguageTag).where(inArray(questionLanguageTag.questionId, questionRows.map((r) => r.id)));
  const tags = new Map(tagRows.map((t) => [t.questionId, t.tag as "python" | "c" | "neutral"]));
  const questions: Question[] = questionRows.map((r) => {
    const tag = tags.get(r.id);
    return { ...toCoreQuestion(r), ...(tag === undefined ? {} : { language_tag: tag }) };
  });
  const misconceptions: MisconceptionType[] = misRows.map((r) => ({
    id: r.id,
    concept_id: r.conceptId,
    description: r.description,
    indicators: r.indicators,
  }));
  return {
    id: cur.id,
    slug: cur.slug,
    title: cur.title,
    version: cur.version,
    status: cur.status,
    ...(cur.generation !== null && { generation: cur.generation }),
    concepts,
    questions,
    misconceptions,
  };
}

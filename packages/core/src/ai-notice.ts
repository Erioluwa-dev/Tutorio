/**
 * The plain-English lines that tell students Tutorio is an AI and can be wrong (E-014). One place, so the screens,
 * the sign-up page and the notes export all say the same thing.
 */

/** The quiet line under teaching text, feedback, tutor replies and study notes, and the footer of the notes export. */
export const AI_NOTICE_TEXT = "Tutorio is an AI tutor and can make mistakes. Check important answers.";

/** One sentence next to the sign-up button. */
export const AI_SIGNUP_TEXT = "Tutorio is an AI tutor. It can make mistakes, so check important answers.";

/** The stronger label for an answer a model marked against a guide. */
export const AI_GRADE_NOTICE = "This grade was given by AI against a marking guide and may be wrong.";

/** Notice wording by variant; a new case (for example an unverified question) is one more entry. */
export const AI_NOTICE_VARIANTS = {
  general: AI_NOTICE_TEXT,
  grade: AI_GRADE_NOTICE,
} as const;

export type AiNoticeVariant = keyof typeof AI_NOTICE_VARIANTS;

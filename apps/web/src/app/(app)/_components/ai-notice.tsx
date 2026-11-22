import { AI_NOTICE_VARIANTS, type AiNoticeVariant } from "@tutorio/core";
import { ReportMistake, type ReportTarget } from "./report-mistake";

/**
 * One quiet line that says Tutorio is an AI and can be wrong, with an optional "Report a mistake" beside it (E-014).
 * `general` sits under teaching, feedback, tutor replies and study notes. `grade` is the stronger label for an answer
 * a model marked against a guide; further variants (for example for an unverified question) are one more entry in
 * `AI_NOTICE_VARIANTS`. The line prints with study notes; the report control does not.
 */
export function AiNotice({ variant = "general", report }: { variant?: AiNoticeVariant; report?: ReportTarget }) {
  return (
    <div className={variant === "general" ? "ai-notice" : `ai-notice ${variant}`}>
      <p>{AI_NOTICE_VARIANTS[variant]}</p>
      {report !== undefined && <ReportMistake target={report} />}
    </div>
  );
}

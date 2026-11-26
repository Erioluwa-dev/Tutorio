import type { SessionView } from "@tutorio/learning";
import { ExternalPrerequisite } from "./_backend/external-prerequisite";
import { DiagnosticQuestion } from "./diagnostic-question";
import { Feedback } from "./feedback";
import { MasterySummary } from "./mastery-summary";
import { Completed, Paused } from "./paused-completed";
import { PracticeQuestion } from "./practice-question";
import { PrerequisiteCheck } from "./prerequisite-check";
import { ReviewSummary } from "./review-summary";
import { Reteach, Teaching } from "./teaching";

export function SessionViewSwitch({ view }: { view: SessionView }) {
  switch (view.kind) {
    case "diagnostic_question":
      return <DiagnosticQuestion view={view} />;
    case "teaching":
      return <Teaching view={view} />;
    case "practice_question":
      return <PracticeQuestion view={view} />;
    case "feedback":
      return <Feedback view={view} />;
    case "reteach":
      return <Reteach view={view} />;
    case "prerequisite_check":
      return <PrerequisiteCheck view={view} />;
    case "external_prerequisite":
      return <ExternalPrerequisite view={view} />;
    case "mastery_summary":
      return <MasterySummary view={view} />;
    case "review_summary":
      return <ReviewSummary view={view} />;
    case "paused":
      return <Paused view={view} />;
    case "completed":
      return <Completed view={view} />;
  }
}

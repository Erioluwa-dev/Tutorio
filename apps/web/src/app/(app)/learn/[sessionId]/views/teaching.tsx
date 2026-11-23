import type { ReteachView, TeachingView } from "@tutorio/learning";
import { continueAction } from "@/app/actions";
import { AiNotice } from "../../../_components/ai-notice";
import { ReadAloudButton } from "../../../_components/read-aloud-button";
import { RichText } from "../../../_components/rich-text";
import { StepButton } from "../../../_components/step-button";
import { StreamedExplanation } from "../../../_components/streamed-explanation";
import { ViewFrame } from "./view-frame";
import { WorkedExample } from "./worked-example";

export function Teaching({ view }: { view: TeachingView }) {
  return (
    <ViewFrame view={view}>
      <h2>The idea</h2>
      {view.pending ? (
        <StreamedExplanation sessionId={view.sessionId} />
      ) : (
        <>
          <div className="stage-card teach-card">
            <div className="teach-card-tools">
              <ReadAloudButton icon label="Read the explanation aloud" texts={[view.explanation]} />
            </div>
            <RichText text={view.explanation} />
          </div>
          <AiNotice report={{ kind: "teaching", sessionId: view.sessionId, conceptId: view.conceptId }} />
          {view.worked !== null && <WorkedExample worked={view.worked} />}
          <div className="actions action-bar">
            <StepButton className="btn btn-primary" action={continueAction.bind(null, view.sessionId)} label="Try a question" pendingLabel="Finding a question..." />
          </div>
        </>
      )}
    </ViewFrame>
  );
}

export function Reteach({ view }: { view: ReteachView }) {
  return (
    <ViewFrame view={view}>
      <h2>Another way to see it</h2>
      {view.pending ? (
        <StreamedExplanation sessionId={view.sessionId} />
      ) : (
        <>
          <div className="stage-card teach-card">
            <div className="teach-card-tools">
              <ReadAloudButton icon label="Read the explanation aloud" texts={[view.explanation]} />
            </div>
            <RichText text={view.explanation} />
          </div>
          <AiNotice report={{ kind: "teaching", sessionId: view.sessionId, conceptId: view.conceptId }} />
          <div className="actions action-bar">
            <StepButton className="btn btn-primary" action={continueAction.bind(null, view.sessionId)} label="Try a fresh question" pendingLabel="Finding a question..." />
          </div>
        </>
      )}
    </ViewFrame>
  );
}

"use client";

import { useEffect, useRef } from "react";
import { StudentStep, type StudentStepStatus } from "@tutorio/agent-ui/tutorio";
import { useJobRun } from "@/lib/job-events-client";
import { describeStage, formatWhen, type RunView, type StepView, type WireState } from "@/lib/run-steps";
import "@tutorio/agent-ui/styles.css";
import "./run-steps.css";

const STATUS: Record<WireState, StudentStepStatus> = { pending: "pending", running: "streaming", paused: "pending", succeeded: "success", failed: "error" };

function TickIcon() {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m5 12 5 5 9-10" />
    </svg>
  );
}

function Row({ step }: { step: StepView }) {
  const words = describeStage(step.stage, step.state, step.counts);
  return (
    <li>
      <StudentStep icon={<TickIcon />} title={words.title} detail={words.detail} status={STATUS[step.state]} />
      {step.children.length > 0 && (
        <ol className="run-substeps" aria-label={`Parts of: ${words.title}`}>
          {step.children.map((c) => (
            <Row key={c.runId} step={c} />
          ))}
        </ol>
      )}
    </li>
  );
}

const credits = (n: number): string => `${String(n)} ${n === 1 ? "credit" : "credits"}`;

/** The steps of a course being built, in plain language (D-39). Presentational: `JobRunSteps` feeds it from the live stream. */
export function RunSteps({ run, failure, label = "Course building steps" }: { run: RunView; failure: string | null; label?: string }) {
  return (
    <div className="run-steps">
      <ol className="run-list" aria-label={label}>
        {run.steps.length === 0 && run.limited === null && !run.providerFailed && (
          <li>
            <StudentStep icon={<TickIcon />} title="Getting started" detail="Lining up the work" status={run.ended === null ? "streaming" : "success"} />
          </li>
        )}
        {run.steps.map((s) => (
          <Row key={s.runId} step={s} />
        ))}
      </ol>
      {run.paused !== null && (
        <p role="status" className="panel warn run-note">
          Waiting for the AI service, we&apos;ll retry at {formatWhen(run.paused.retryAt)}. You can leave this page open; nothing is lost.
        </p>
      )}
      {run.limited !== null && (
        <div role="status" className="panel warn run-note">
          <p>
            <strong>Limited</strong> for now
          </p>
          <p>
            This needs {credits(run.limited.shortfall)} more than you have right now.{" "}
            {run.limited.nextAvailableAt === null ? "Credits free up as your earlier work ages out." : `Enough credits free up at ${formatWhen(run.limited.nextAvailableAt)}.`}
          </p>
        </div>
      )}
      {run.providerFailed && (
        <p role="status" className="panel danger run-note">
          We couldn&apos;t reach the AI service after several tries. Nothing was lost; please try again later.
        </p>
      )}
      {failure !== null && (
        <p role="alert" className="panel danger run-note">
          {failure}
        </p>
      )}
    </div>
  );
}

/** Follows one job over the events stream. Key it by job id so a new job starts a fresh view. `onEnd` is told the job's final status once, when the stream's end frame arrives. */
export function JobRunSteps({ jobId, onEnd, label }: { jobId: string; onEnd?: (status: string) => void; label?: string }) {
  const { run, failure } = useJobRun(jobId);
  const latest = useRef(onEnd);
  useEffect(() => {
    latest.current = onEnd;
  });
  const ended = run.ended;
  useEffect(() => {
    if (ended !== null) latest.current?.(ended);
  }, [ended]);
  return <RunSteps run={run} failure={failure} {...(label !== undefined && { label })} />;
}

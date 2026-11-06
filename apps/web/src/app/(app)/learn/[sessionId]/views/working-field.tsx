import { VoiceInputButton } from "../../../_components/voice-input-button";
import { PhotoOfWorking } from "./photo-of-working";

/** Matches WORKING_LIMITS in @tutorio/core: up to 30 lines of 200 characters. */
const MAX_CHARS = 4000;

/**
 * Optional working for a maths answer, one step per line (T-010). It has the stable id `working` so the
 * "photo of working" control (T-004) can fill it with the transcribed text for the student to edit.
 */
export function WorkingField({ sessionId }: { sessionId: string }) {
  return (
    <div className="field">
      <label htmlFor="working">Show your working (optional)</label>
      <p id="working-hint" className="muted">
        Write one step per line. Each line is checked against the one before it. Your final answer above decides the result.
      </p>
      <textarea
        id="working"
        name="working"
        rows={5}
        maxLength={MAX_CHARS}
        autoComplete="off"
        spellCheck={false}
        aria-describedby="working-hint"
      />
      <VoiceInputButton targetId="working" />
      <PhotoOfWorking sessionId={sessionId} targetId="working" />
    </div>
  );
}

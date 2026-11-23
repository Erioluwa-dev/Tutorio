"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";

export interface SetupPlace {
  institution: string;
  institutionName: string;
  programme: string;
  level: number;
}

/**
 * First visit to My semester: a short "where do you study?" step before the course list. Nothing is stored. The only
 * real choice today is UNILAG Computer Science, 100 level, first semester, so the picker confirms it and Continue shows
 * the list. Shown again only while the student has no enrolments.
 *
 * The wrapper stays mounted when enrolments change, so leaving the last course does not throw the student back to the
 * picker mid-visit: `showPicker` is read once, when the page first renders it.
 */
export function SemesterSetup({
  showPicker,
  place,
  courseCount,
  units,
  children,
}: {
  showPicker: boolean;
  /** Passed in from the server: the semester constants live beside database code that must not reach the browser. */
  place: SetupPlace;
  courseCount: number;
  units: number;
  children: ReactNode;
}) {
  const [picking, setPicking] = useState(showPicker);
  const [continued, setContinued] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // After Continue, move focus to the list's heading so keyboard and screen reader users land on what appeared.
    if (continued) listRef.current?.querySelector<HTMLElement>("#semester-heading")?.focus();
  }, [continued]);

  if (!picking) return <div ref={listRef}>{children}</div>;
  return (
    <div className="setup">
      <p className="eyebrow">Set up your semester</p>
      <h1 id="setup-heading">Where do you study?</h1>
      <p className="setup-lede">We will load your courses and their topics.</p>
      <form
        className="setup-form"
        aria-labelledby="setup-heading"
        onSubmit={(e) => {
          e.preventDefault();
          setPicking(false);
          setContinued(true);
        }}
      >
        <div className="field">
          <label htmlFor="setup-university">University</label>
          <select id="setup-university" defaultValue={place.institution}>
            <option value={place.institution}>{place.institutionName}</option>
          </select>
        </div>
        <div className="field">
          <label htmlFor="setup-programme">Programme</label>
          <select id="setup-programme" defaultValue="cs">
            <option value="cs">{place.programme}</option>
          </select>
        </div>
        <div className="field">
          <label htmlFor="setup-level">Level</label>
          <select id="setup-level" defaultValue={String(place.level)}>
            <option value={String(place.level)}>{place.level} level</option>
          </select>
        </div>
        <fieldset className="segmented setup-semester">
          <legend>Semester</legend>
          <div className="segmented-options">
            <label>
              <input type="radio" name="setup-semester" value="first" defaultChecked />
              First
            </label>
            <label className="is-disabled">
              <input type="radio" name="setup-semester" value="second" disabled aria-describedby="second-soon" />
              Second <span id="second-soon" className="soon">Coming soon</span>
            </label>
          </div>
        </fieldset>
        <p className="help setup-more">This is the only university, programme and level open today.</p>
        <p className="setup-found">
          {courseCount === 0 ? (
            "No courses are listed for this semester yet."
          ) : (
            <>
              <strong>
                {courseCount} {courseCount === 1 ? "course" : "courses"} found
              </strong>{" "}
              for first semester{units > 0 ? `, ${String(units)} ${units === 1 ? "unit" : "units"}` : ""}.
            </>
          )}
        </p>
        <button type="submit" className="btn btn-primary btn-block">
          Continue
        </button>
      </form>
    </div>
  );
}

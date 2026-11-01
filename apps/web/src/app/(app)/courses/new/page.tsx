import Link from "next/link";
import { StartCourseForm } from "../../_components/start-course-form";

export default function NewCoursePage() {
  return (
    <>
      <p className="crumb"><Link href="/dashboard">← Today</Link></p>
      <div className="split">
        <section>
          <p className="eyebrow">New course</p>
          <h1 className="display">What do you want to be able to <em>do</em>?</h1>
          <p className="lede">
            We build a course around your goal and level, then start with a short check so you begin
            where you actually are.
          </p>
          <dl className="facts">
            <div><dt>Subjects</dt><dd>Programming, maths, physics, chemistry</dd></div>
            <div><dt>First step</dt><dd>A five-minute check. &ldquo;I don&rsquo;t know&rdquo; is a fine answer.</dd></div>
            <div><dt>Building</dt><dd>Usually under a minute. Every answer key is checked before you see it.</dd></div>
          </dl>
        </section>
        <section className="sheet" aria-label="Course details">
          <StartCourseForm />
        </section>
      </div>
    </>
  );
}

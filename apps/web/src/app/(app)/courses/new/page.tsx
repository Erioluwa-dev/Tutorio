import { BackButton } from "../../_components/row-icons";
import { StartCourseForm } from "../../_components/start-course-form";

export default function NewCoursePage() {
  return (
    <>
      <BackButton href="/dashboard" label="Back to Today" />
      <h1>Start a new course</h1>
      <p>Tell us what you want to learn and we will build a course around your goal and experience.</p>
      <StartCourseForm />
    </>
  );
}

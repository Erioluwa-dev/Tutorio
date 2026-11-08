import { Breadcrumbs } from "../../_components/page-chrome";
import { StartCourseForm } from "../../_components/start-course-form";

export default function NewCoursePage() {
  return (
    <>
      <Breadcrumbs items={[{ label: "Dashboard", href: "/dashboard" }, { label: "New course" }]} />
      <h1>Start a new course</h1>
      <p>Tell us what you want to learn and we will build a course around your goal and experience.</p>
      <StartCourseForm />
    </>
  );
}

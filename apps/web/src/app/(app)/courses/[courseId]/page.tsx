import Link from "next/link";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import type { MasteryState } from "@tutorio/core";
import { getAuth, getLearning } from "@/lib/server";
import { MasteryBadge } from "../../_components/mastery-badge";
import { StartSessionForm } from "../../_components/start-session-form";

const completedStates = new Set<MasteryState>(["PROFICIENT", "MASTERED"]);

export default async function CoursePage({ params }: { params: Promise<{ courseId: string }> }) {
  const { courseId } = await params;
  const session = await getAuth().api.getSession({ headers: await headers() });
  if (session === null) redirect("/sign-in");
  const course = await getLearning().getCourseProgress(session.user.id, courseId);
  if (course === null) notFound();
  const completed = course.mastery.filter((concept) => completedStates.has(concept.state)).length;

  return (
    <div>
      <p><Link href="/dashboard">Back to dashboard</Link></p>
      <h1>{course.title}</h1>
      <p>
        {completed} of {course.mastery.length} concepts are proficient or mastered.
      </p>
      <p><Link href={`/courses/${course.courseId}/materials`}>Your notes and materials</Link></p>
      <ul className="plain">
        {course.mastery.map((concept) => (
          <li key={concept.conceptId}>
            <h2>{concept.name}</h2>
            <MasteryBadge state={concept.state} />
            <StartSessionForm courseId={course.courseId} conceptId={concept.conceptId} label="Start on this concept" />
            <p><Link href={`/courses/${course.courseId}/concepts/${concept.conceptId}`}>Study notes</Link></p>
          </li>
        ))}
      </ul>
    </div>
  );
}

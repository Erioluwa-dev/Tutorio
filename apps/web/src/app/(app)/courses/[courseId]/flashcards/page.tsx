import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { listDeck, listDueFlashcards } from "@tutorio/db";
import { getAuth, getDb, getLearning, getMaterials } from "@/lib/server";
import { FlashcardScreen } from "../../../_components/flashcard-screen";
import { reviewCourseFlashcardAction } from "./actions";
import "../course.css";

export const dynamic = "force-dynamic";

export default async function CourseFlashcardsPage({ params }: { params: Promise<{ courseId: string }> }) {
  const { courseId } = await params;
  const session = await getAuth().api.getSession({ headers: await headers() });
  if (session === null) redirect("/sign-in");
  const userId = session.user.id;
  const course = await getLearning().getCourseProgress(userId, courseId);
  const uploads = await getMaterials().listMaterials(userId, courseId);
  if (course === null || uploads === null) notFound();
  const now = new Date();
  const owner = { courseId };
  const [deck, due] = await Promise.all([listDeck(getDb(), userId, owner), listDueFlashcards(getDb(), userId, now, owner)]);

  return (
    <FlashcardScreen
      title={course.title}
      backHref={`/courses/${courseId}`}
      backLabel={`Back to ${course.title}`}
      materialsHref={`/courses/${courseId}/materials`}
      deck={deck}
      due={due}
      fileNames={new Map(uploads.map((u) => [u.id, u.fileName]))}
      rateFor={(cardId) => reviewCourseFlashcardAction.bind(null, courseId, cardId)}
      now={now}
    />
  );
}

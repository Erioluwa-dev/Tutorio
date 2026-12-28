import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { getModule, listDeck, listDueFlashcards } from "@tutorio/db";
import { getAuth, getDb, getMaterials } from "@/lib/server";
import { FlashcardScreen } from "../../../_components/flashcard-screen";
import { reviewModuleFlashcardAction } from "./actions";
import "../module.css";

export const dynamic = "force-dynamic";

export default async function ModuleFlashcardsPage({ params }: { params: Promise<{ moduleId: string }> }) {
  const { moduleId } = await params;
  const session = await getAuth().api.getSession({ headers: await headers() });
  if (session === null) redirect("/sign-in");
  const userId = session.user.id;
  const uploads = await getMaterials().listModuleMaterials(userId, moduleId);
  const mod = uploads === null ? null : await getModule(getDb(), moduleId);
  if (uploads === null || mod === null) notFound();
  const now = new Date();
  const owner = { moduleId };
  const [deck, due] = await Promise.all([listDeck(getDb(), userId, owner), listDueFlashcards(getDb(), userId, now, owner)]);

  return (
    <FlashcardScreen
      title={mod.code}
      backHref={`/semester/${moduleId}`}
      backLabel={`Back to ${mod.title}`}
      materialsHref={`/semester/${moduleId}`}
      deck={deck}
      due={due}
      fileNames={new Map(uploads.map((u) => [u.id, u.fileName]))}
      rateFor={(cardId) => reviewModuleFlashcardAction.bind(null, moduleId, cardId)}
      now={now}
    />
  );
}

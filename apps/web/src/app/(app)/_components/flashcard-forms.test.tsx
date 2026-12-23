import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { FormState } from "@/lib/form-state";
import { FlashcardReview, MakeFlashcardsButton, MakeStudyPackButton, StudyPackReady } from "./flashcard-forms";

const action = async (): Promise<FormState> => Promise.resolve({ error: null });
const card = { id: "f1", front: "What is a base case?", back: "The input with no recursive call.", sourceQuote: "needs no recursive call", fileName: "notes.pdf", page: 2 };

describe("flashcard review", () => {
  test("starts with only the front and a Show answer button; the back and ratings stay hidden", () => {
    const html = renderToStaticMarkup(<FlashcardReview card={card} rate={action} />);
    expect(html).toContain("What is a base case?");
    expect(html).toContain("Show answer");
    expect(html).not.toContain("The input with no recursive call.");
    expect(html).not.toContain('value="again"');
  });

  test("asks for recall before the answer is shown", () => {
    const html = renderToStaticMarkup(<FlashcardReview card={card} rate={action} />);
    expect(html).toContain("Answer it in your head first, then check.");
    expect(html.indexOf("Answer it in your head first")).toBeLessThan(html.indexOf("Show answer"));
  });

  test("make flashcards names the file it acts on", () => {
    const html = renderToStaticMarkup(<MakeFlashcardsButton action={action} fileName="notes.pdf" deckHref="/x" />);
    expect(html).toContain('aria-label="Make flashcards from notes.pdf"');
  });

  test("make study pack names the file it acts on and shows no steps before it is pressed", () => {
    const html = renderToStaticMarkup(<MakeStudyPackButton action={action} fileName="notes.pdf" />);
    expect(html).toContain('aria-label="Make study pack from notes.pdf"');
    expect(html).toContain("Make study pack");
    expect(html).not.toContain("practice quiz");
  });

  test("a finished study pack points to the flashcards as the next step", () => {
    const html = renderToStaticMarkup(<StudyPackReady deckHref="/courses/c1/flashcards" />);
    expect(html).toContain("Your study pack is ready.");
    expect(html).toContain('href="/courses/c1/flashcards"');
  });
});

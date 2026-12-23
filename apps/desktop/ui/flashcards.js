'use strict';

// Flashcards (D-004): a deck per study topic, made by the lead from the topic's saved notes. Review asks the
// student to recall the answer before showing it, then records one of four labelled ratings.

const FLASHCARD_RATINGS = [
  { rating: 'again', label: 'Again', hint: 'Forgot it; show it again in 10 minutes' },
  { rating: 'hard', label: 'Hard', hint: 'Recalled with real effort' },
  { rating: 'good', label: 'Good', hint: 'Recalled after a moment' },
  { rating: 'easy', label: 'Easy', hint: 'Recalled instantly' },
];

const flashcards = { courseId: null, conceptId: null, card: null, revealed: false, busy: false };

const flashcardDialog = document.createElement('dialog');
flashcardDialog.className = 'flashcard-dialog';
flashcardDialog.setAttribute('aria-labelledby', 'flashcard-title');
const flashcardHeading = node('div', undefined, 'dialog-heading');
const flashcardHeadingCopy = node('div');
const flashcardTitle = node('h2', 'Flashcards');
flashcardTitle.id = 'flashcard-title';
flashcardTitle.tabIndex = -1;
const flashcardDetail = node('p', '');
flashcardDetail.setAttribute('role', 'status');
flashcardHeadingCopy.append(flashcardTitle, flashcardDetail);
flashcardHeading.append(flashcardHeadingCopy, surfaceButton('Close', () => flashcardDialog.close()));
const flashcardBody = node('div', undefined, 'flashcard-body');
flashcardDialog.append(flashcardHeading, flashcardBody);
document.body.append(flashcardDialog);

function flashcardWhen(value) {
  const due = new Date(value);
  if (!value || Number.isNaN(due.getTime())) return '';
  const minutes = Math.round((due.getTime() - Date.now()) / 60_000);
  if (minutes <= 0) return 'now';
  const relative = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
  if (minutes < 60) return relative.format(minutes, 'minute');
  if (minutes < 24 * 60) return relative.format(Math.round(minutes / 60), 'hour');
  return `${relative.format(Math.round(minutes / (24 * 60)), 'day')} (${dateLabel(value)})`;
}

function flashcardError(error) {
  flashcardDetail.textContent = operationError(error, 'Couldn’t load flashcards. Try again.');
}

async function openFlashcards(conceptId = null) {
  if (!study.courseId) return;
  flashcards.courseId = study.courseId;
  if (!flashcardDialog.open) flashcardDialog.showModal();
  if (conceptId) await startFlashcardReview(conceptId);
  else await showFlashcardDecks();
}

async function showFlashcardDecks() {
  flashcards.conceptId = null;
  flashcards.card = null;
  flashcardTitle.textContent = 'Flashcards';
  flashcardDetail.textContent = 'Loading decks…';
  flashcardBody.replaceChildren();
  let view;
  try {
    view = await invoke('flashcard_decks', { courseId: flashcards.courseId });
  } catch (error) {
    flashcardError(error);
    return;
  }
  const decks = view.decks ?? [];
  const due = decks.reduce((sum, deck) => sum + deck.due, 0);
  flashcardDetail.textContent = decks.length
    ? `${due} ${due === 1 ? 'card' : 'cards'} due across ${decks.length} ${decks.length === 1 ? 'deck' : 'decks'}.`
    : 'No flashcards yet. Use “Make flashcards” on a saved study guide.';
  for (const deck of decks) {
    const card = node('article', undefined, 'learning-card');
    const row = node('div', undefined, 'learning-row');
    const copy = node('div');
    const next = deck.due > 0 ? `${deck.due} due now` : `Next card due ${flashcardWhen(deck.next_due_at)}`;
    copy.append(node('h3', deck.title), node('p', `${deck.cards} ${deck.cards === 1 ? 'card' : 'cards'} · ${next}`, 'learning-meta'));
    const review = surfaceButton(deck.due > 0 ? 'Review' : 'Open deck', () => void startFlashcardReview(deck.concept_id),
      deck.due > 0 ? 'primary' : 'secondary');
    row.append(copy, review);
    card.append(row);
    flashcardBody.append(card);
  }
  flashcardTitle.focus();
}

async function startFlashcardReview(conceptId) {
  flashcards.conceptId = conceptId;
  await showNextFlashcard();
}

async function showNextFlashcard() {
  flashcards.revealed = false;
  flashcardBody.replaceChildren();
  let next;
  try {
    next = await invoke('next_flashcard', { courseId: flashcards.courseId, conceptId: flashcards.conceptId });
  } catch (error) {
    flashcardError(error);
    return;
  }
  flashcards.card = next.card;
  flashcardTitle.textContent = next.deck?.title ?? 'Flashcards';
  const back = surfaceButton('All decks', () => void showFlashcardDecks());
  if (!next.card) {
    flashcardDetail.textContent = next.next_due_at
      ? `Nothing due in this deck. Next card due ${flashcardWhen(next.next_due_at)}.`
      : 'This deck has no cards.';
    const actions = node('div', undefined, 'dialog-actions');
    actions.append(back);
    flashcardBody.append(actions);
    back.focus();
    return;
  }
  const due = next.deck?.due ?? 1;
  flashcardDetail.textContent = `${due} ${due === 1 ? 'card' : 'cards'} due. Recall the answer before you show it.`;
  renderFlashcard(back);
}

function renderFlashcard(back) {
  const card = flashcards.card;
  flashcardBody.replaceChildren();
  const face = node('article', undefined, 'learning-card flashcard-face');
  face.append(node('p', 'Question', 'learning-meta'), node('h3', card.front, 'flashcard-front'));
  const actions = node('div', undefined, 'dialog-actions');
  if (!flashcards.revealed) {
    face.append(node('p', 'Say or write your answer first, then show it to check.', 'learning-copy'));
    const show = surfaceButton('Show answer', () => {
      flashcards.revealed = true;
      renderFlashcard(back);
    }, 'primary');
    actions.append(back, show);
    flashcardBody.append(face, actions);
    show.focus();
    return;
  }
  face.append(
    node('p', 'Answer', 'learning-meta'),
    node('p', card.back, 'learning-copy flashcard-back'),
    node('p', `From your notes: “${card.quote}”`, 'learning-meta'),
  );
  const ratings = node('div', undefined, 'learning-actions');
  ratings.setAttribute('role', 'group');
  ratings.setAttribute('aria-label', 'How well did you recall it?');
  for (const option of FLASHCARD_RATINGS) {
    const button = surfaceButton(option.label, () => void rateFlashcard(option.rating), option.rating === 'good' ? 'primary' : 'secondary');
    button.title = option.hint;
    button.setAttribute('aria-description', option.hint);
    ratings.append(button);
  }
  actions.append(back);
  flashcardBody.append(face, node('p', 'How well did you recall it?', 'learning-meta'), ratings, actions);
  ratings.querySelector('.button-primary')?.focus();
}

async function rateFlashcard(rating) {
  if (flashcards.busy || !flashcards.card) return;
  flashcards.busy = true;
  try {
    const result = await invoke('rate_flashcard', { courseId: flashcards.courseId, cardId: flashcards.card.id, rating });
    await showNextFlashcard();
    flashcardDetail.textContent = `Saved. That card is due ${flashcardWhen(result.due_at)}. ${flashcardDetail.textContent}`;
  } catch (error) {
    flashcardError(error);
  } finally {
    flashcards.busy = false;
  }
}

function makeFlashcards(concept) {
  void changeStudy([{ type: 'generate_flashcards', conceptId: concept.id }], {
    pending: `Writing flashcards for “${concept.title}” from your notes…`,
    success: `Flashcards for “${concept.title}” are ready.`,
    applied() { void openFlashcards(concept.id); },
  });
}

'use strict';

const coursePanes = ['draft', 'study', 'assessments', 'readiness'];
const MAX_IMAGES_PER_TARGET = 4;
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const ALLOWED_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

const study = {
  courseId: null,
  pane: 'draft',
  view: null,
  loading: null,
  action: null,
  attemptId: null,
  courseImages: [],
  answers: new Map(),
  answerImages: new Map(),
  assisted: false,
  timer: null,
  autosaveTimer: null,
  autosave: null,
};

function node(tag, text, className) {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (className) element.className = className;
  return element;
}

function surfaceButton(label, onClick, style = 'secondary') {
  const button = node('button', label, `button button-${style}`);
  button.type = 'button';
  button.addEventListener('click', onClick);
  return button;
}

function surfaceStatus(surface, message, { retry = false, error = false, focus = false } = {}) {
  const panel = elements[`${surface}-status`];
  const status = elements[`${surface}-message`];
  panel.hidden = !message;
  panel.dataset.tone = error ? 'error' : '';
  status.textContent = message;
  elements[`retry-${surface}`].hidden = !retry;
  if (message && focus) status.focus();
}

function operationError(error, fallback) {
  if (typeof error === 'string' && error.trim()) return error;
  return fallback;
}

function isSensitiveFileName(name) {
  return /^\.(?:env|ssh|npmrc|netrc|pypirc|git-credentials)/i.test(name)
    || /(^|[.\s_-])(?:secrets?|credentials?|passwords?|tokens?|api[\s_-]?keys?|private[\s_-]?keys?|id[\s_-](?:rsa|dsa|ecdsa|ed25519)|pem|pfx|p12|key)([.\s_-]|$)/i.test(name);
}

function emptyCard(title, description) {
  const card = node('div', undefined, 'learning-card');
  card.append(node('h3', title), node('p', description, 'learning-copy'));
  return card;
}

function dateLabel(value, includeTime = false) {
  if (!value) return '';
  const source = /^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T00:00:00` : value;
  const date = new Date(source);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
    ...(includeTime ? { timeStyle: 'short' } : {}),
  }).format(date);
}

function labelFor(value) {
  const label = String(value ?? '').replaceAll('_', ' ').replaceAll('-', ' ');
  return label.charAt(0).toUpperCase() + label.slice(1);
}

function showSetup(open) {
  elements['study-setup'].hidden = !open;
  elements['toggle-study-setup'].setAttribute('aria-expanded', String(open));
}

function stripImagePreview({ id, name, mimeType, sizeBytes }) {
  return { id, name, mimeType, sizeBytes };
}

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunk = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunk) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunk));
  }
  return btoa(binary);
}

async function uploadSelectedImages(fileList, existingCount) {
  const files = [...fileList];
  if (!files.length) return [];
  if (existingCount + files.length > MAX_IMAGES_PER_TARGET) {
    throw `Attach up to ${MAX_IMAGES_PER_TARGET} images here.`;
  }
  const payloads = [];
  for (const file of files) {
    if (isSensitiveFileName(file.name)) {
      throw 'Choose study images without secret or credential filenames.';
    }
    if (!ALLOWED_IMAGE_TYPES.has(file.type) && !/\.(png|jpe?g|webp|gif)$/i.test(file.name)) {
      throw 'Choose PNG, JPEG, WebP, or GIF images only.';
    }
    if (!file.size || file.size > MAX_IMAGE_BYTES) {
      throw 'Each attached image must be under 4 MB.';
    }
    const dataBase64 = arrayBufferToBase64(await file.arrayBuffer());
    payloads.push({
      name: file.name,
      mimeType: file.type || 'image/png',
      dataBase64,
    });
  }
  return invoke('upload_study_images', { images: payloads });
}

function renderAttachmentGrid(container, items, onRemove = null) {
  container.replaceChildren();
  container.hidden = !items?.length;
  if (!items?.length) return;
  for (const [index, item] of items.entries()) {
    const card = node('figure', undefined, 'attachment-card');
    if (item.dataUrl) {
      const thumb = document.createElement('img');
      thumb.className = 'attachment-thumb';
      thumb.src = item.dataUrl;
      thumb.alt = item.name;
      card.append(thumb);
    }
    const meta = node('div', undefined, 'attachment-meta');
    meta.append(node('figcaption', item.name, 'attachment-name'));
    if (onRemove) {
      const remove = surfaceButton('Remove', () => onRemove(index));
      remove.classList.add('attachment-remove');
      remove.setAttribute('aria-label', `Remove ${item.name}`);
      meta.append(remove);
    }
    card.append(meta);
    container.append(card);
  }
}

function renderCourseImageList() {
  renderAttachmentGrid(elements['study-course-image-list'], study.courseImages, (index) => {
    study.courseImages.splice(index, 1);
    renderCourseImageList();
  });
}

function renderSetup(view) {
  elements['study-topic'].value = view.topic ?? '';
  elements['study-familiarity'].value = String(Math.max(0, familiarityLevels.indexOf(view.familiarity)));
  syncFamiliarityLabel();
  elements['study-university-level'].value = view.universityLevel ?? '';
  elements['study-syllabus'].value = view.syllabus ?? '';
  elements['study-exam-date'].value = view.examDate ?? '';
  elements['study-target'].value = view.targetPercent;
  elements['study-syllabus-file'].value = '';
  elements['study-course-images'].value = '';
  study.courseImages = [...(view.images ?? [])];
  renderCourseImageList();
}

function showCoursePane(pane, moveFocus = true) {
  study.pane = pane;
  for (const name of coursePanes) {
    elements[`pane-${name}`].hidden = name !== pane;
    const tab = elements[`tab-${name}`];
    if (name === pane) tab.setAttribute('aria-current', 'page');
    else tab.removeAttribute('aria-current');
  }
  if (pane === 'draft') {
    elements['study-status'].hidden = true;
    clearInterval(study.timer);
    if (moveFocus) elements['draft-content'].focus();
    return;
  }
  if (moveFocus) elements[`${pane}-title`].focus();
  if (study.view) {
    elements['study-status'].hidden = !elements['study-message'].textContent;
    if (pane === 'assessments') refreshExamTimer();
    else clearInterval(study.timer);
  } else {
    void loadStudy();
  }
}

function resetStudy(courseId) {
  clearInterval(study.timer);
  Object.assign(study, {
    courseId, view: null, loading: null, action: null, attemptId: null,
    courseImages: [], answers: new Map(), answerImages: new Map(), assisted: false, timer: null,
  });
  showSetup(false);
  elements['study-configure'].reset();
  elements['study-pilot'].reset();
  elements['study-course-image-list'].replaceChildren();
  elements['study-course-image-list'].hidden = true;
  elements['study-next'].hidden = true;
  elements['study-notes'].hidden = true;
  elements['toggle-study-setup'].disabled = true;
  elements['assessment-list'].replaceChildren();
  elements['assessment-attempt'].replaceChildren();
  elements['assessment-attempt'].hidden = true;
  elements['readiness-content'].replaceChildren();
  surfaceStatus('study', '');
  showCoursePane('draft', false);
}

function loadStudy() {
  if (study.loading) return study.loading;
  const courseId = study.courseId;
  surfaceStatus('study', 'Loading study workspace…');
  const loading = Promise.resolve()
    .then(() => invoke('study_view', { courseId }))
    .then((view) => {
      if (study.loading !== loading) return;
      study.view = view;
      surfaceStatus('study', '');
      renderSetup(view);
      showSetup(view.concepts.length === 0 && view.activities.length === 0);
      elements['toggle-study-setup'].disabled = false;
      renderStudy();
      return view;
    })
    .catch((error) => {
      if (study.loading !== loading) return;
      surfaceStatus('study', operationError(error, 'Couldn’t load this study workspace.'), { retry: true, error: true });
    })
    .finally(() => {
      if (study.loading === loading) study.loading = null;
      if (study.pane === 'draft') elements['study-status'].hidden = true;
    });
  study.loading = loading;
  return loading;
}

function setStudyBusy(busy) {
  elements['study-configure'].inert = busy;
  elements['study-pilot'].inert = busy;
  for (const id of ['study-notes', 'study-next', 'assessment-list', 'assessment-attempt']) {
    elements[id].inert = busy;
  }
}

function changeStudy(actions, { pending, success = '', setup = false, applied, restoreFocus = true } = {}) {
  if (study.action || !study.view) return Promise.resolve(false);
  const courseId = study.courseId;
  const activeElement = document.activeElement;
  let completed = false;
  let returnFocus = false;
  setStudyBusy(true);
  surfaceStatus('study', pending, { focus: restoreFocus });
  const action = Promise.resolve().then(async () => {
    if (study.autosave) await study.autosave;
    for (const payload of actions) {
      const view = payload
        ? await invoke('study_action', { courseId, action: payload })
        : await invoke('study_view', { courseId });
      study.view = view;
      if (setup && (payload?.type === 'configure' || payload?.type === 'load_pilot')) renderSetup(view);
    }
    completed = true;
    applied?.();
    renderStudy();
    returnFocus = document.activeElement === elements['study-message'];
    surfaceStatus('study', typeof success === 'function' ? success() : success);
    return true;
  }).catch((error) => {
    const previousAttempt = selectedAttempt();
    renderStudyContent();
    if (previousAttempt?.status === 'in_progress') refreshExamTimer();
    surfaceStatus('study', operationError(error, 'Couldn’t complete that action. Try again.'), { error: true, focus: restoreFocus });
    return false;
  }).finally(() => {
    setStudyBusy(false);
    study.action = null;
    if (restoreFocus && completed && returnFocus) {
      if (activeElement?.isConnected && !activeElement.closest('[hidden]')) activeElement.focus();
      else elements[`${study.pane}-title`]?.focus();
    }
  });
  study.action = action;
  return action;
}

function renderStudyContent() {
  renderNotes();
  renderReadiness();
}

function renderStudy() {
  renderStudyContent();
  renderAssessments();
}

function studyActionLabel(view, conceptCount = view.concepts.length) {
  if (view.next.activityId) return 'Open assessment';
  if (view.next.conceptId) return 'Open concept';
  return conceptCount ? 'View readiness' : 'Open course setup';
}

function openStudyRecommendation(view) {
  const next = view.next;
  if (!next) return;
  if (next.activityId) {
    showCoursePane('assessments');
    if (selectedAttempt()?.activityId === next.activityId) {
      document.getElementById('assessment-attempt-title')?.focus();
      return;
    }
    selectAttempt(null);
    renderAssessments();
    const activity = [...elements['assessment-list'].children].find((item) => item.dataset.activityId === next.activityId);
    activity?.querySelector('button')?.focus();
  } else if (next.conceptId) {
    const note = [...elements['study-concepts'].children].find((item) => item.dataset.conceptId === next.conceptId);
    note?.querySelector('h3')?.focus();
  } else if (view.concepts.length) {
    showCoursePane('readiness');
  } else {
    showSetup(true);
    elements['study-topic'].focus();
  }
}

async function refreshTodayRecommendation() {
  const request = ++state.todayRequest;
  state.todayRecommendation = null;
  renderTodayHero();

  let views;
  try {
    views = new Map((await invoke('study_today')).map((view) => [view.courseId, view]));
  } catch {
    return;
  }
  if (request !== state.todayRequest || state.location !== 'today') return;
  for (const course of state.courses) {
    const view = views.get(course.id);
    if (!view?.next) continue;
    const reviews = view.reviewAt.map(Date.parse).filter(Number.isFinite);
    const now = Date.now();
    const due = reviews.filter((at) => at <= now).length;
    const nextReview = reviews.length ? dateLabel(Math.min(...reviews)) : '';
    const review = due ? `${due} ${due === 1 ? 'review' : 'reviews'} due` : nextReview && `Next review ${nextReview}`;
    const days = daysUntil(view.examDate);
    const examSoon = days !== null && days >= 0 && days <= 7;
    const priority = due ? 4 : examSoon ? 3 : view.active ? 2 : 1;
    const urgencyOrder = due ? Math.min(...reviews) : examSoon ? days : Number.POSITIVE_INFINITY;
    const current = state.todayRecommendation;
    if (current && (priority < current.priority || (priority === current.priority && urgencyOrder >= current.urgencyOrder))) continue;
    state.todayRecommendation = {
      course, priority, urgencyOrder,
      title: view.next.title,
      description: view.next.description,
      actionLabel: studyActionLabel(view, view.conceptCount),
      urgency: [review, examCountdown(days)].filter(Boolean).join(' · '),
    };
  }
  renderTodayHero();
}

const INLINE_MATH_SYMBOLS = {
  times: '×', cdot: '·', div: '÷', pm: '±', approx: '≈', neq: '≠', ne: '≠', le: '≤', leq: '≤', ge: '≥', geq: '≥',
  to: '→', rightarrow: '→', Rightarrow: '⇒', infty: '∞', degree: '°', circ: '°', percent: '%',
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', Delta: 'Δ', theta: 'θ', lambda: 'λ', mu: 'μ', pi: 'π',
  rho: 'ρ', sigma: 'σ', Sigma: 'Σ', omega: 'ω', Omega: 'Ω', phi: 'φ', epsilon: 'ε',
};
const SUPERSCRIPTS = { 0: '⁰', 1: '¹', 2: '²', 3: '³', 4: '⁴', 5: '⁵', 6: '⁶', 7: '⁷', 8: '⁸', 9: '⁹', '-': '⁻', n: 'ⁿ' };

/** Turns simple inline LaTeX into the symbols a person would write by hand; null when it is too complex. */
function handwrittenMath(latex) {
  let text = latex
    .replace(/\^\{?\\circ\}?/g, '°')
    .replace(/\\(?:text|mathrm|operatorname)\{([^{}]*)\}/g, '$1')
    .replace(/\\frac\{([^{}]*)\}\{([^{}]*)\}/g, (_, a, b) => `${/^\w+$/.test(a) ? a : `(${a})`}/${/^\w+$/.test(b) ? b : `(${b})`}`)
    .replace(/\\sqrt\{([^{}]*)\}/g, (_, a) => (/^\w+$/.test(a) ? `√${a}` : `√(${a})`))
    .replace(/\\[,;: !]/g, ' ')
    .replace(/\\%/g, '%')
    .replace(/\\([A-Za-z]+)/g, (match, name) => INLINE_MATH_SYMBOLS[name] ?? match)
    .replace(/\^\{?([0-9n-]+)\}?/g, (match, power) => (
      [...power].every((ch) => SUPERSCRIPTS[ch]) ? [...power].map((ch) => SUPERSCRIPTS[ch]).join('') : match
    ))
    .replace(/_\{([^{}]*)\}/g, '_$1')
    .replace(/[{}]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return text === '' || text.includes('\\') ? null : text;
}

/** Appends text with **bold** as a highlighter mark and simple $math$ written out by hand. */
function appendHandwrittenInline(parent, text) {
  for (const [index, part] of text.split(/\*\*([^*]+)\*\*/g).entries()) {
    if (!part) continue;
    const target = index % 2 === 1 ? node('strong', undefined, 'note-highlight') : parent;
    for (const [mathIndex, piece] of part.split(/\$(?=\S)([^$\n]*?\S)\$(?!\d)/g).entries()) {
      if (!piece) continue;
      if (mathIndex % 2 === 0) {
        target.append(document.createTextNode(piece));
      } else {
        const written = handwrittenMath(piece);
        target.append(written === null ? node('code', piece) : node('span', written, 'note-inline-math'));
      }
    }
    if (target !== parent) parent.append(target);
  }
}

const DIAGRAM_MARKER = /^\[\[\s*diagram\s+(\d+)\s*\]\]$/i;

/** Diagram numbers placed with [[diagram N]] lines in any of the texts. */
function placedDiagrams(...texts) {
  const placed = new Set();
  for (const text of texts) {
    for (const line of String(text || '').split('\n')) {
      const match = DIAGRAM_MARKER.exec(line.trim());
      if (match) placed.add(Number(match[1]));
    }
  }
  return placed;
}

/** A hand-drawn diagram drawn by Tutorio as SVG; nothing when it could not be drawn. */
function diagramFigure(diagram, label = 'Diagram') {
  if (!diagram?.svg) return null;
  const figure = node('figure', undefined, 'note-figure');
  const img = document.createElement('img');
  img.className = 'note-figure-img';
  img.alt = label;
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(diagram.svg)}`;
  figure.append(img);
  return figure;
}

function renderNoteBody(text, { handwritten = false, math = [], diagrams = [], extraDiagrams = [] } = {}) {
  const wrapper = node('div', undefined, handwritten ? 'note-body note-handwritten' : 'note-body');
  const pictures = new Map(math.filter((item) => item?.svg).map((item) => [item.latex, item.svg]));
  const textNode = (tag, content, className) => {
    if (!handwritten) return node(tag, content, className);
    const element = node(tag, undefined, className);
    appendHandwrittenInline(element, content);
    return element;
  };
  const segments = String(text || '').split(/^```[^\n]*\n([\s\S]*?)^```[ \t]*$/gm);
  for (const [index, segment] of segments.entries()) {
    if (index % 2 === 1) {
      const diagram = node('pre', undefined, 'note-diagram');
      diagram.append(node('code', segment.trimEnd()));
      wrapper.append(diagram);
      continue;
    }
    const blocks = segment
      .replace(/^(#{1,3} .+)$/gm, '\n\n$1\n\n')
      .replace(/^[ \t]*(\[\[\s*diagram\s+\d+\s*\]\])[ \t]*$/gim, '\n\n$1\n\n')
      .split(/\n{2,}/);
    for (const rawBlock of blocks) {
      const block = rawBlock.trim();
      if (!block) continue;
      const marker = DIAGRAM_MARKER.exec(block);
      if (marker) {
        const figure = diagramFigure(diagrams[Number(marker[1]) - 1], `Diagram ${marker[1]}`);
        if (figure) wrapper.append(figure);
      } else if (/^#{1,3} /.test(block)) {
        wrapper.append(textNode('h4', block.replace(/^#{1,3} +/, '')));
      } else if (block.startsWith('$$') && block.endsWith('$$')) {
        const latex = block.slice(2, -2).trim();
        const svg = pictures.get(latex);
        if (svg) {
          const line = node('div', undefined, 'note-calculation note-calculation-picture');
          const img = document.createElement('img');
          img.className = 'formula-svg';
          img.alt = latex;
          img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
          line.append(img);
          wrapper.append(line);
        } else {
          wrapper.append(node('div', latex, 'note-calculation'));
        }
      } else if (block.split('\n').every((line) => /^[-*]\s+/.test(line.trim()))) {
        const list = node('ul', undefined, 'rubric-list');
        for (const line of block.split('\n')) {
          list.append(textNode('li', line.trim().replace(/^[-*]\s+/, '')));
        }
        wrapper.append(list);
      } else {
        wrapper.append(textNode('p', block, 'learning-copy'));
      }
    }
  }
  for (const number of extraDiagrams) {
    const figure = diagramFigure(diagrams[number - 1], `Diagram ${number}`);
    if (figure) wrapper.append(figure);
  }
  return wrapper;
}

function renderFormulaCards(formulas) {
  const section = node('div', undefined, 'formula-section');
  section.append(node('h4', 'Key formulas'));
  const grid = node('div', undefined, 'formula-grid');
  for (const item of formulas) {
    const figure = node('figure', undefined, 'formula-card');
    if (item.svg) {
      const img = document.createElement('img');
      img.className = 'formula-svg';
      img.alt = item.meaning ? `${item.meaning}: ${item.latex}` : item.latex;
      img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(item.svg)}`;
      figure.append(img);
    } else {
      figure.append(node('code', item.latex, 'formula-code'));
    }
    if (item.meaning) {
      figure.append(node('figcaption', item.meaning, 'formula-caption'));
    }
    grid.append(figure);
  }
  section.append(grid);
  return section;
}

async function handleNotesPdf(mode, conceptId = null) {
  if (!study.courseId || study.action) return;
  const command = mode === 'open' ? 'open_notes_pdf' : 'save_notes_pdf';
  const pending = mode === 'open' ? 'Typesetting PDF study notes…' : 'Saving PDF study notes…';
  surfaceStatus('study', pending, { focus: false });
  try {
    const result = await invoke(command, { courseId: study.courseId, conceptId });
    const message = mode === 'open'
      ? 'Opened PDF study notes in your viewer.'
      : `Saved PDF study notes to ${result?.path ?? 'Downloads'}.`;
    surfaceStatus('study', message);
  } catch (error) {
    surfaceStatus('study', operationError(error, 'Couldn’t prepare the PDF study notes.'), { error: true, focus: true });
  }
}

async function openConceptVideoSearch(topic) {
  try {
    await invoke('open_concept_video_search', { topic });
  } catch (error) {
    surfaceStatus('study', operationError(error, 'Couldn’t open YouTube.'), { error: true });
  }
}

function renderNotes() {
  const view = study.view;
  const next = view.next;
  const concepts = elements['study-concepts'];
  const nextAction = elements['study-next-action'];
  elements['study-next'].hidden = !next;
  if (next) {
    elements['study-next-title'].textContent = next.title;
    elements['study-next-description'].textContent = next.description;
    nextAction.hidden = false;
    nextAction.textContent = studyActionLabel(view);
    nextAction.onclick = () => openStudyRecommendation(view);
  }
  elements['study-notes'].hidden = false;
  elements['study-concept-count'].textContent = `${view.concepts.length} ${view.concepts.length === 1 ? 'concept' : 'concepts'}`;
  elements['study-notes-pdf-actions'].hidden = view.concepts.length === 0;
  concepts.replaceChildren();
  if (!view.concepts.length) {
    concepts.append(emptyCard('No concept notes yet', 'Add a syllabus or load sample material in course setup.'));
    return;
  }
  for (const concept of view.concepts) {
    const card = node('article', undefined, 'learning-card study-note-card');
    card.dataset.conceptId = concept.id;
    const title = node('h3', concept.title);
    title.tabIndex = -1;
    card.append(title, node('p', concept.summary, 'learning-copy'));
    const diagrams = concept.diagrams || [];
    const placed = placedDiagrams(concept.body, concept.example);
    const unplaced = diagrams.map((_, index) => index + 1).filter((number) => !placed.has(number));
    if (concept.body || unplaced.length) {
      card.append(renderNoteBody(concept.body, { diagrams, extraDiagrams: unplaced }));
    }
    if (concept.formulas?.length) {
      card.append(renderFormulaCards(concept.formulas));
    }
    if (concept.example) {
      const example = node('section', undefined, 'note-worked-example');
      example.append(
        node('h4', 'Worked example', 'note-worked-title'),
        renderNoteBody(concept.example, { handwritten: true, math: concept.exampleMath, diagrams }),
      );
      card.append(example);
    }
    if (concept.source) card.append(node('p', `Source · ${concept.source}`, 'learning-meta'));
    const review = dateLabel(concept.reviewAt);
    const practice = `${concept.attemptCount} ${concept.attemptCount === 1 ? 'attempt' : 'attempts'}`;
    const detail = [labelFor(concept.mastery), practice, review && `Review ${review}`].filter(Boolean).join(' · ');
    const footer = node('div', undefined, 'learning-row');
    const buttons = node('div', undefined, 'learning-actions');
    buttons.append(
      surfaceButton('Find video explanations', () => void openConceptVideoSearch(concept.title)),
      surfaceButton('Open concept guide PDF', () => void handleNotesPdf('open', concept.id)),
      surfaceButton('Save concept guide PDF', () => void handleNotesPdf('save', concept.id)),
      surfaceButton('Mark studied', () => {
        void changeStudy([{ type: 'record_study', conceptId: concept.id }], {
          pending: 'Recording study…',
          success: 'Study recorded.',
        });
      }),
    );
    footer.append(node('p', detail, 'learning-meta'), buttons);
    card.append(footer);
    concepts.append(card);
  }
}

function selectedAttempt() {
  return study.view?.attempts.find(({ id }) => id === study.attemptId);
}

function selectAttempt(attempt) {
  study.attemptId = attempt?.id ?? null;
  study.answers = new Map(attempt?.answers.map(({ questionId, text }) => [questionId, text]));
  study.answerImages = new Map(
    attempt?.answers.map(({ questionId, images }) => [questionId, [...(images ?? [])]]) ?? [],
  );
  study.assisted = attempt?.assisted ?? false;
}

function attemptStartAction(activity) {
  const active = study.view.attempts.find((attempt) => attempt.activityId === activity.id && attempt.status === 'in_progress');
  if (active) {
    selectAttempt(active);
    renderAssessments();
    document.getElementById('assessment-attempt-title')?.focus();
    return;
  }
  void changeStudy([{ type: 'start', activityId: activity.id }], {
    pending: 'Starting assessment…',
    restoreFocus: false,
    applied() {
      selectAttempt(study.view.attempts.find((attempt) => attempt.activityId === activity.id && attempt.status === 'in_progress'));
      queueMicrotask(() => document.getElementById('assessment-attempt-title')?.focus());
    },
  });
}

function renderAssessments() {
  renderAssessmentList();
  renderAttempt();
}

function activityRules(activity) {
  return [
    activity.format && labelFor(activity.format),
    activity.durationMinutes && `${activity.durationMinutes} min`,
    activity.allowedHelp ? 'Help allowed' : 'Independent work',
  ].filter(Boolean).join(' · ');
}

function renderAssessmentList() {
  const list = elements['assessment-list'];
  list.replaceChildren();
  list.hidden = Boolean(selectedAttempt());
  if (!study.view.activities.length) {
    const empty = emptyCard('No assessments yet', 'Load sample material or generate study material from the Study tab.');
    empty.append(surfaceButton('Go to Study', () => showCoursePane('study')));
    list.append(empty);
    return;
  }
  for (const activity of study.view.activities) {
    const card = node('article', undefined, 'learning-card assessment-card');
    card.dataset.activityId = activity.id;
    const attempts = study.view.attempts.filter(({ activityId }) => activityId === activity.id);
    const inProgress = attempts.some(({ status }) => status === 'in_progress');
    const header = node('div', undefined, 'learning-row');
    const copy = node('div');
    copy.append(node('p', labelFor(activity.kind), 'learning-kicker'), node('h3', activity.title));
    const open = surfaceButton(inProgress ? 'Resume' : 'Start', () => attemptStartAction(activity), inProgress ? 'primary' : 'secondary');
    open.setAttribute('aria-label', `${open.textContent} ${activity.title}`);
    header.append(copy);
    if (activity.kind !== 'exam' || !attempts.length || inProgress) header.append(open);
    card.append(header, node('p', activity.instructions, 'learning-copy'), node('p', activityRules(activity), 'learning-meta'));
    const finished = attempts.filter(({ status }) => status !== 'in_progress');
    if (finished.length) {
      const history = node('ul', undefined, 'attempt-history');
      for (const attempt of finished) {
        const item = node('li');
        const score = attempt.score == null ? labelFor(attempt.status) : `${attempt.score} / ${attempt.maxScore}`;
        item.append(node('span', `${score} · ${dateLabel(attempt.startedAt, true)}`), surfaceButton('View results', () => {
          selectAttempt(attempt);
          renderAssessments();
          document.getElementById('assessment-attempt-title')?.focus();
        }));
        history.append(item);
      }
      card.append(history);
    }
    list.append(card);
  }
}

function answerRows() {
  const keys = new Set([...study.answers.keys(), ...study.answerImages.keys()]);
  const rows = [];
  for (const questionId of keys) {
    const text = study.answers.get(questionId) ?? '';
    const images = (study.answerImages.get(questionId) ?? []).map(stripImagePreview);
    if (text.trim() || images.length > 0) {
      rows.push({ questionId, text, images });
    }
  }
  return rows;
}

function sameAnswerImages(left = [], right = []) {
  return left.length === right.length && left.every((img, idx) => img.id === right[idx]?.id);
}

function attemptDirty(attempt) {
  const answers = answerRows();
  return study.assisted !== attempt.assisted || answers.length !== attempt.answers.length
    || answers.some(({ questionId, text, images }) => !attempt.answers.some((answer) => (
      answer.questionId === questionId && answer.text === text && sameAnswerImages(images, answer.images)
    )));
}

function saveCurrentAttempt(restoreFocus = true) {
  if (study.action) return study.action;
  const attempt = selectedAttempt();
  if (attempt?.status !== 'in_progress') return Promise.resolve(true);
  if (attempt.deadline && new Date(attempt.deadline).getTime() <= Date.now()) return finishExpiredAttempt(restoreFocus);
  if (!attemptDirty(attempt)) return Promise.resolve(true);
  return changeStudy([{ type: 'save_answers', attemptId: attempt.id, answers: answerRows(), assisted: study.assisted }], {
    pending: 'Saving answers…',
    success: 'Answer draft saved.',
    restoreFocus,
    applied() { selectAttempt(selectedAttempt()); },
  });
}

async function prepareStudyDeparture() {
  if (state.location !== 'course') return true;
  if (study.action) await study.action;
  if (study.autosave) await study.autosave;
  const saved = await saveCurrentAttempt(false);
  if (!saved) showCoursePane('assessments');
  return saved;
}

function renderAttempt() {
  clearInterval(study.timer);
  const panel = elements['assessment-attempt'];
  const attempt = selectedAttempt();
  const activity = study.view.activities.find(({ id }) => id === attempt?.activityId);
  panel.replaceChildren();
  panel.hidden = !attempt || !activity;
  if (!attempt || !activity) return;
  const back = surfaceButton('Back to assessments', async () => {
    if (!await saveCurrentAttempt(false)) return;
    selectAttempt(null);
    renderAssessments();
    elements['assessments-title'].focus();
  });
  back.id = 'assessment-back';
  const title = node('h3', activity.title);
  title.id = 'assessment-attempt-title';
  title.tabIndex = -1;
  panel.append(back, title, node('p', activity.instructions, 'learning-copy'), node('p', activityRules(activity), 'learning-meta'));
  if (activity.rubric?.length) {
    const rubric = node('ul', undefined, 'rubric-list');
    for (const criterion of activity.rubric) rubric.append(node('li', criterion));
    panel.append(node('h4', 'Assessment criteria'), rubric);
  }
  if (attempt.status === 'in_progress') {
    renderAnswerForm(panel, activity, attempt);
  } else {
    renderResults(panel, activity, attempt);
  }
}

function appendAssignmentFilePicker(field, answer, index, format) {
  const extensions = format === 'sql' ? ['.sql', '.txt'] : ['.txt', '.md'];
  const formats = extensions.join(' or ');
  const picker = node('input');
  picker.type = 'file';
  picker.id = `assessment-file-${index + 1}`;
  picker.accept = extensions.join(',');
  picker.hidden = true;
  const open = surfaceButton('Import an answer file', () => picker.click());
  open.classList.add('assignment-import-button');
  const detail = node('p', `Import a UTF-8 ${formats} file up to 24 KB to replace the text below. Save the draft or submit when ready.`, 'learning-meta');
  detail.id = `assessment-file-detail-${index + 1}`;
  const status = node('p', '', 'learning-meta assignment-file-status');
  status.id = `assessment-file-status-${index + 1}`;
  status.setAttribute('role', 'status');
  open.setAttribute('aria-describedby', detail.id);
  field.append(open, picker, detail, status);

  let importRequest = 0;
  function report(message, error = false) {
    status.textContent = message;
    status.dataset.tone = error ? 'error' : '';
  }
  picker.addEventListener('change', async () => {
    const file = picker.files[0];
    if (!file) return;
    const request = ++importRequest;
    picker.value = '';
    if (isSensitiveFileName(file.name)) {
      report('Choose an answer file without secrets or credentials.', true);
      return;
    }
    if (!extensions.some((extension) => file.name.toLowerCase().endsWith(extension)) || file.size > 24_000) {
      report(`Choose a ${formats} file up to 24 KB.`, true);
      return;
    }
    const original = answer.value;
    const isCurrent = () => picker.isConnected && study.pane === 'assessments' && request === importRequest;
    report('Reading the file…');
    let contents;
    try {
      contents = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
    } catch {
      if (isCurrent()) report('Couldn’t read the file as UTF-8 text.', true);
      return;
    }
    if (!isCurrent()) return;
    if (study.action || answer.value !== original) {
      report('The answer changed while reading the file. Choose the file again to replace it.', true);
      return;
    }
    if (!contents.trim() || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(contents)) {
      report('Choose a UTF-8 text file with a written answer.', true);
      return;
    }
    answer.value = contents;
    answer.dispatchEvent(new Event('input', { bubbles: true }));
    report('Answer imported.');
    answer.focus();
  });
}

function appendAssignmentImagePicker(field, questionId, index) {
  const picker = node('input');
  picker.type = 'file';
  picker.id = `assessment-images-${index + 1}`;
  picker.accept = 'image/png,image/jpeg,image/webp,image/gif';
  picker.multiple = true;
  picker.hidden = true;
  const open = surfaceButton('Attach handwritten/work images', () => picker.click());
  open.classList.add('assignment-import-button');
  const detail = node('p', 'Attach up to 4 PNG, JPEG, WebP, or GIF photos (up to 4 MB each) of handwritten equations, diagrams, or worked steps.', 'learning-meta');
  const status = node('p', '', 'learning-meta assignment-file-status');
  status.setAttribute('role', 'status');
  const grid = node('div', undefined, 'attachment-grid');

  function refreshGrid() {
    const list = study.answerImages.get(questionId) ?? [];
    renderAttachmentGrid(grid, list, (removeIdx) => {
      list.splice(removeIdx, 1);
      study.answerImages.set(questionId, list);
      refreshGrid();
      scheduleExamSave();
    });
  }
  refreshGrid();

  picker.addEventListener('change', async () => {
    const chosen = picker.files;
    if (!chosen?.length) return;
    const current = study.answerImages.get(questionId) ?? [];
    status.textContent = 'Uploading image(s)…';
    status.dataset.tone = '';
    try {
      const uploaded = await uploadSelectedImages(chosen, current.length);
      study.answerImages.set(questionId, [...current, ...uploaded]);
      refreshGrid();
      scheduleExamSave();
      status.textContent = `${uploaded.length === 1 ? '1 image' : `${uploaded.length} images`} attached.`;
    } catch (error) {
      status.textContent = operationError(error, 'Couldn’t attach the selected image(s).');
      status.dataset.tone = 'error';
    } finally {
      picker.value = '';
    }
  });

  field.append(open, picker, detail, status, grid);
}

function renderAnswerForm(panel, activity, attempt) {
  const form = node('form', undefined, 'learning-form answer-form');
  form.id = 'assessment-answer-form';
  if (attempt.deadline) {
    const timer = node('p', undefined, 'exam-timer');
    timer.id = 'assessment-clock';
    timer.setAttribute('role', 'timer');
    panel.append(timer, node('p', 'Answers save as you work. Only answers saved before the deadline count.', 'learning-meta'));
  }
  for (const [index, question] of activity.questions.entries()) {
    const field = node('fieldset', undefined, 'answer-field');
    const points = `${question.points} ${question.points === 1 ? 'point' : 'points'}`;
    const label = node('legend', `${index + 1}. ${question.prompt}`);
    field.append(label);
    const questionFigure = diagramFigure({ svg: question.diagramSvg }, `Diagram for question ${index + 1}`);
    if (questionFigure) field.append(questionFigure);
    field.append(node('p', points, 'learning-meta'));
    if (question.choices.length) {
      for (const choice of question.choices) {
        const option = node('label', undefined, 'answer-choice');
        const input = node('input');
        input.type = 'radio';
        input.name = `question-${index}`;
        input.value = choice;
        input.checked = study.answers.get(question.id) === choice;
        input.addEventListener('change', () => {
          study.answers.set(question.id, input.value);
          scheduleExamSave();
        });
        option.append(input, node('span', choice));
        field.append(option);
      }
    } else {
      const answer = node('textarea');
      answer.value = study.answers.get(question.id) ?? '';
      answer.rows = 4;
      answer.setAttribute('aria-label', `Answer to question ${index + 1}`);
      if (activity.format === 'sql' || activity.format === 'code') answer.classList.add('code-answer');
      answer.addEventListener('input', () => {
        study.answers.set(question.id, answer.value);
        scheduleExamSave();
      });
      if (activity.kind === 'assignment') {
        appendAssignmentFilePicker(field, answer, index, activity.format);
        if (activity.format === 'written') appendAssignmentImagePicker(field, question.id, index);
      }
      field.append(answer);
    }
    form.append(field);
  }
  if (activity.allowedHelp) {
    const assistance = node('label', undefined, 'answer-choice');
    const toggle = node('input');
    toggle.id = 'assessment-assisted';
    toggle.type = 'checkbox';
    toggle.checked = study.assisted;
    toggle.disabled = attempt.assisted;
    toggle.addEventListener('change', () => { study.assisted = toggle.checked; });
    assistance.append(toggle, node('span', 'I used help on this attempt'));
    form.append(assistance);
  }
  const actions = node('div', undefined, 'learning-actions');
  const save = surfaceButton('Save answer draft', () => void saveCurrentAttempt());
  save.id = 'assessment-save';
  const submit = node('button', 'Submit answers', 'button button-primary');
  submit.id = 'assessment-submit';
  submit.type = 'submit';
  actions.append(save, submit);
  form.append(actions);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (attempt.deadline && new Date(attempt.deadline).getTime() <= Date.now()) {
      void finishExpiredAttempt();
      return;
    }
    void changeStudy([{ type: 'submit', attemptId: attempt.id, answers: answerRows(), assisted: study.assisted }], {
      pending: 'Submitting answers…',
      success: () => selectedAttempt()?.status === 'timed_out' ? 'Exam time ended.' : 'Assessment submitted.',
    });
  });
  panel.append(form);
  if (study.pane === 'assessments') refreshExamTimer();
}

function scheduleExamSave() {
  const attempt = selectedAttempt();
  if (!attempt?.deadline || attempt.status !== 'in_progress') return;
  clearTimeout(study.autosaveTimer);
  study.autosaveTimer = setTimeout(() => {
    const current = selectedAttempt();
    if (current?.id !== attempt.id || study.action || study.autosave || !attemptDirty(current)) return;
    const courseId = study.courseId;
    const answers = answerRows();
    study.autosave = invoke('study_action', {
      courseId, action: { type: 'save_answers', attemptId: current.id, answers, assisted: false },
    }).then((view) => {
      if (study.courseId !== courseId || study.attemptId !== current.id) return;
      study.view = view;
      if (selectedAttempt()?.status !== 'in_progress' && !study.action) {
        renderStudy();
      }
    }).catch((error) => {
      if (study.courseId === courseId && !study.action) {
        surfaceStatus('study', operationError(error, 'Couldn’t autosave. Save the draft manually.'), { error: true });
      }
    }).finally(() => {
      study.autosave = null;
      if (study.courseId === courseId && study.attemptId === current.id && selectedAttempt()?.status === 'in_progress'
          && JSON.stringify(answerRows()) !== JSON.stringify(answers)) scheduleExamSave();
    });
  }, 180);
}

function finishExpiredAttempt(restoreFocus = true) {
  if (study.action) return study.action;
  return changeStudy([null], {
    pending: 'Checking the exam deadline…',
    success: () => selectedAttempt()?.status === 'timed_out' ? 'Exam time ended.' : '',
    restoreFocus,
  });
}

function refreshExamTimer() {
  clearInterval(study.timer);
  const attempt = selectedAttempt();
  const timer = document.getElementById('assessment-clock');
  if (!attempt?.deadline || !timer) return;
  const deadline = new Date(attempt.deadline).getTime();
  if (!Number.isFinite(deadline)) return;
  const update = () => {
    const seconds = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
    const minutes = Math.floor(seconds / 60);
    timer.textContent = seconds
      ? `${minutes}:${String(seconds % 60).padStart(2, '0')} remaining`
      : 'Time is up. Finalizing saved answers…';
    if (!seconds) {
      clearInterval(study.timer);
      if (!study.action) queueMicrotask(() => void finishExpiredAttempt(false));
    }
    return seconds;
  };
  if (update()) study.timer = setInterval(update, 1000);
}

function renderResults(panel, activity, attempt) {
  const results = node('section', undefined, 'learning-results');
  results.id = 'assessment-results';
  const heading = node('h4', attempt.status === 'timed_out' ? 'Time expired' : 'Results');
  results.append(heading);
  if (attempt.score != null) {
    results.append(node('p', `${attempt.score} / ${attempt.maxScore} points`, 'result-score'));
  } else if (attempt.status === 'submitted') {
    results.append(node('p', 'Scoring pending review.', 'learning-copy'));
  }
  if (attempt.status === 'submitted' && attempt.feedback.some(({ verdict }) => verdict === 'needs_review')) {
    const disclosure = node('p', 'Requesting feedback sends the question, your written submission, and the assessment criteria to the selected tutor.', 'learning-meta');
    disclosure.id = 'assessment-review-detail';
    const review = surfaceButton('Request scored feedback', () => {
      void changeStudy([{ type: 'review_written', attemptId: attempt.id }], {
        pending: 'Requesting written feedback…',
        success: () => selectedAttempt()?.score == null ? 'Feedback review is pending.' : 'Scored feedback is ready.',
      });
    }, 'primary');
    review.id = 'assessment-review-written';
    review.setAttribute('aria-describedby', disclosure.id);
    results.append(review, disclosure);
  }
  if (attempt.assisted) results.append(node('p', 'Help was used on this attempt.', 'learning-meta'));
  for (const feedback of attempt.feedback) {
    const question = activity.questions.find(({ id }) => id === feedback.questionId);
    const item = node('article', undefined, 'feedback-item');
    const verdict = labelFor(feedback.verdict);
    const score = feedback.points == null || feedback.verdict === 'needs_review' ? verdict : `${verdict} · ${feedback.points} / ${feedback.maxPoints} points`;
    if (question) {
      item.append(node('h5', question.prompt));
      const figure = diagramFigure({ svg: question.diagramSvg }, 'Question diagram');
      if (figure) item.append(figure);
    }
    item.append(node('p', score, 'learning-kicker'), node('p', feedback.message, 'learning-copy'));
    const answer = attempt.answers.find(({ questionId }) => questionId === feedback.questionId);
    if (answer?.text) item.append(node('p', `Your answer · ${answer.text}`, 'learning-meta'));
    if (answer?.images?.length) {
      const grid = node('div', undefined, 'attachment-grid');
      renderAttachmentGrid(grid, answer.images);
      item.append(grid);
    }
    results.append(item);
  }
  panel.append(results);
}

function daysUntil(examDate) {
  if (!examDate) return null;
  const today = new Date();
  const start = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());
  const end = Date.parse(`${examDate}T00:00:00Z`);
  return Number.isFinite(end) ? Math.round((end - start) / 86400000) : null;
}

function examCountdown(days) {
  if (days === null) return '';
  if (days < 0) return 'Exam date passed';
  if (days === 0) return 'Exam today';
  return `${days} ${days === 1 ? 'day' : 'days'} until the exam`;
}

function renderReadiness() {
  const view = study.view;
  const readiness = view.readiness;
  const content = elements['readiness-content'];
  const card = node('section', undefined, 'learning-card learning-feature');
  const metrics = node('div', undefined, 'readiness-metrics');
  const actual = node('div');
  const target = node('div');
  const coverage = node('div');
  actual.append(node('strong', `${readiness.percent}%`), node('span', 'Current readiness'));
  target.append(node('strong', `${readiness.targetPercent}%`), node('span', 'Target score'));
  coverage.append(node('strong', `${readiness.covered} / ${readiness.total}`), node('span', 'Concepts covered'));
  metrics.append(actual, target, coverage);
  const progress = node('progress');
  progress.max = 100;
  progress.value = readiness.percent;
  progress.setAttribute('aria-label', 'Current readiness');
  card.append(metrics, progress);
  const exam = node('section', undefined, 'learning-card');
  exam.id = 'readiness-exam';
  exam.append(node('h3', 'Exam date'));
  const days = daysUntil(readiness.examDate);
  if (days === null) {
    exam.append(node('p', 'No exam date scheduled.', 'learning-copy'));
  } else {
    exam.append(node('p', `${dateLabel(readiness.examDate)} · ${examCountdown(days)}`, 'learning-copy'));
  }
  exam.append(surfaceButton('Edit exam date and target', () => {
    showCoursePane('study');
    showSetup(true);
    elements['study-exam-date'].focus();
  }));
  content.replaceChildren(card, exam);
}

for (const pane of coursePanes) {
  elements[`tab-${pane}`].addEventListener('click', async () => {
    if (pane === study.pane || state.transitioning || study.action) return;
    if (study.pane === 'assessments' && !await saveCurrentAttempt(false)) return;
    showCoursePane(pane);
  });
}
elements['retry-study'].addEventListener('click', () => {
  elements[`${study.pane}-title`].focus();
  void loadStudy();
});
elements['toggle-study-setup'].addEventListener('click', () => showSetup(elements['study-setup'].hidden));
const familiarityLevels = ['beginner', 'intermediate', 'advanced'];

function syncFamiliarityLabel() {
  const slider = elements['study-familiarity'];
  const level = familiarityLevels[slider.valueAsNumber];
  const label = level[0].toUpperCase() + level.slice(1);
  slider.setAttribute('aria-valuetext', label);
  elements['study-familiarity-label'].value = label;
}

elements['study-familiarity'].addEventListener('input', syncFamiliarityLabel);
elements['study-configure'].addEventListener('submit', (event) => {
  event.preventDefault();
  const generate = event.submitter?.id === 'study-generate';
  const actions = [{
    type: 'configure',
    topic: elements['study-topic'].value.trim(),
    syllabus: elements['study-syllabus'].value.trim(),
    familiarity: familiarityLevels[elements['study-familiarity'].valueAsNumber],
    universityLevel: Number(elements['study-university-level'].value) || null,
    examDate: elements['study-exam-date'].value || null,
    targetPercent: elements['study-target'].valueAsNumber,
    images: study.courseImages.map(stripImagePreview),
  }];
  if (generate) actions.push({ type: 'generate' });
  void changeStudy(actions, {
    pending: generate ? 'Generating study material…' : 'Saving course setup…',
    success: generate ? 'Study material is ready.' : 'Course setup saved.',
    setup: true,
    applied() { if (generate) showSetup(false); },
  });
});
elements['study-pilot'].addEventListener('submit', (event) => {
  event.preventDefault();
  if (study.view?.activities.length && !window.confirm('Replace the current study material with this sample?')) return;
  void changeStudy([{ type: 'load_pilot', subject: elements['study-pilot-subject'].value }], {
    pending: 'Loading sample material…',
    success: 'Sample study material loaded.',
    setup: true,
    applied() { showSetup(false); },
  });
});
elements['study-syllabus-file'].addEventListener('change', async ({ target }) => {
  const file = target.files[0];
  if (!file) return;
  const courseId = study.courseId;
  if (isSensitiveFileName(file.name)) {
    target.value = '';
    surfaceStatus('study', 'Choose a syllabus file. Files named for secrets or credentials can’t be imported.', { error: true });
    return;
  }
  if (!file.name.toLowerCase().endsWith('.txt') || file.size > 32_000) {
    target.value = '';
    surfaceStatus('study', 'Choose a .txt syllabus up to 32 KB.', { error: true });
    return;
  }
  try {
    const text = await file.text();
    if (study.courseId !== courseId || target.files[0] !== file) return;
    elements['study-syllabus'].value = text;
    surfaceStatus('study', 'Syllabus text loaded. Save setup to keep it with this course.');
  } catch {
    if (study.courseId !== courseId || target.files[0] !== file) return;
    surfaceStatus('study', 'Couldn’t read the syllabus file.', { error: true });
  }
});
elements['open-course-pdf'].addEventListener('click', () => void handleNotesPdf('open'));
elements['save-course-pdf'].addEventListener('click', () => void handleNotesPdf('save'));
elements['study-course-images'].addEventListener('change', async ({ target }) => {
  if (!target.files?.length) return;
  const courseId = study.courseId;
  surfaceStatus('study', 'Attaching course image(s)…');
  try {
    const uploaded = await uploadSelectedImages(target.files, study.courseImages.length);
    if (study.courseId !== courseId) return;
    study.courseImages = [...study.courseImages, ...uploaded];
    renderCourseImageList();
    surfaceStatus('study', 'Course image(s) attached. Save setup or generate your study plan to keep them with this course.');
  } catch (error) {
    if (study.courseId !== courseId) return;
    surfaceStatus('study', operationError(error, 'Couldn’t attach the selected image(s).'), { error: true });
  } finally {
    target.value = '';
  }
});

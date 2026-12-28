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
  stale: false,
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
  hideOutlineCheck();
}

function showCoursePane(pane, moveFocus = true) {
  study.pane = pane;
  for (const name of coursePanes) {
    elements[`pane-${name}`].hidden = name !== pane;
  }
  markCourseTab();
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
    if (study.stale) refreshStudy();
  } else {
    void loadStudy();
  }
}

function resetStudy(courseId) {
  clearInterval(study.timer);
  Object.assign(study, {
    courseId, view: null, loading: null, action: null, attemptId: null,
    courseImages: [], answers: new Map(), answerImages: new Map(), assisted: false, timer: null, stale: false,
  });
  showSetup(false);
  renderGuideStatus();
  elements['study-configure'].reset();
  elements['study-pilot'].reset();
  elements['study-course-image-list'].replaceChildren();
  elements['study-course-image-list'].hidden = true;
  elements['study-next'].hidden = true;
  elements['study-roadmap'].hidden = true;
  elements['study-roadmap-items'].replaceChildren();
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
      study.stale = false;
      surfaceStatus('study', '');
      renderSetup(view);
      showSetup(view.concepts.length === 0 && view.activities.length === 0 && !(view.roadmap?.length));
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

/** Re-reads the course without the loading state, after the learner was in its conversation. */
function refreshStudy() {
  study.stale = false;
  void changeStudy([null], {
    pending: 'Refreshing…',
    restoreFocus: false,
    // An open setup form may hold edits the learner has not saved yet.
    applied() { if (elements['study-setup'].hidden) renderSetup(study.view); },
  });
}

function setStudyBusy(busy) {
  elements['study-configure'].inert = busy;
  elements['study-pilot'].inert = busy;
  for (const id of ['study-roadmap', 'study-notes', 'study-next', 'assessment-list', 'assessment-attempt']) {
    elements[id].inert = busy;
  }
}

// The course window stays mounted when the learner returns to chat.
const guideJobs = new Map();

function renderGuideStatus() {
  const job = guideJobs.get(study.courseId);
  const status = elements['guide-status'];
  status.hidden = !job;
  status.textContent = job?.message || '';
  status.dataset.tone = job?.error ? 'error' : '';
  for (const button of elements['pane-study'].querySelectorAll('[data-guide-action]'))
    button.disabled = !!job?.running;
}

function packButton(topic, title) {
  const button = surfaceButton('Make study pack', () => makeStudyPack(topic, title));
  button.dataset.guideAction = '';
  return button;
}

async function generateGuide(actions, pending, success) {
  const courseId = study.courseId;
  if (guideJobs.get(courseId)?.running) return false;
  const job = { running: true, message: pending };
  guideJobs.set(courseId, job);
  renderGuideStatus();
  try {
    let view;
    const original = study.view;
    for (const action of actions) {
      view = await invoke('study_action', { courseId, action });
    }
    job.message = success;
    // A course reload or an assessment save can finish during generation.
    // Read the latest course in that case, without replacing the open answer form.
    while (study.courseId === courseId) {
      const work = study.loading || study.action || study.autosave;
      if (work) {
        await work;
        continue;
      }
      if (!study.view) break;
      if (study.view !== original) {
        const previous = study.view;
        view = await invoke('study_view', { courseId });
        if (study.courseId !== courseId) break;
        if (study.view !== previous || study.action || study.autosave || study.loading) continue;
      }
      const previousConcepts = study.view.concepts;
      study.view = view;
      renderStudyContent(previousConcepts);
      if (actions.at(-1).type === 'build_study_pack') renderAssessmentList();
      break;
    }
    return true;
  } catch (error) {
    job.error = true;
    job.message = operationError(error, 'Could not finish generating study material. Try again.');
    return false;
  } finally {
    job.running = false;
    if (study.courseId === courseId) renderGuideStatus();
  }
}

function changeStudy(actions, { pending, success = '', setup = false, applied, restoreFocus = true } = {}) {
  if (study.action || !study.view) return Promise.resolve(false);
  if (['plan_roadmap', 'generate', 'build_study_pack'].includes(actions.at(-1)?.type))
    return generateGuide(actions, pending, success);
  if (guideJobs.get(study.courseId)?.running && ['configure', 'load_pilot'].includes(actions[0]?.type))
    return Promise.resolve(false);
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

function renderStudyContent(previousConcepts) {
  renderRoadmap();
  renderNotes(previousConcepts);
  renderReadiness();
  renderGuideStatus();
}

function renderStudy() {
  renderStudyContent();
  renderAssessments();
}

function studyActionLabel(view, conceptCount = view.concepts?.length ?? 0) {
  if (view.next.activityId) return 'Open assessment';
  if (view.next.conceptId) return 'Open concept';
  if (view.next.roadmapSubtopic) return 'Open roadmap';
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
    showCoursePane('study');
    const note = [...elements['study-concepts'].children].find((item) => item.dataset.conceptId === next.conceptId);
    note?.querySelector('h3')?.focus();
  } else if (next.roadmapSubtopic) {
    showCoursePane('study');
    const item = [...elements['study-roadmap-items'].children].find((card) => card.dataset.subtopic === next.roadmapSubtopic);
    (item?.querySelector('button') ?? elements['roadmap-generate-next'])?.focus();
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
      readiness: examReadinessText(view.readiness, course.title),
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

/** Renders inline Markdown (**bold**, *italic*, `code`, and $math$ with Typst SVG or handwritten fallback). */
function appendRichInline(parent, text, { handwritten = false, inlinePictures = new Map() } = {}) {
  const source = String(text ?? '');
  if (!source) return;
  const tokenPattern = /`([^`\n]+)`|\$(?=\S)([^$\n]*?\S)\$(?!\d)|\*\*(?=\S)([^\n]*?\S)\*\*|\*(?!\*)(?=\S)([^*\n]*?\S)\*(?!\*)/g;
  let lastIndex = 0;
  let match;
  while ((match = tokenPattern.exec(source)) !== null) {
    if (match.index > lastIndex) {
      parent.append(document.createTextNode(source.slice(lastIndex, match.index)));
    }
    const [, codeSpan, mathSpan, boldSpan, italicSpan] = match;
    if (codeSpan !== undefined) {
      parent.append(node('code', codeSpan, 'note-inline-code'));
    } else if (mathSpan !== undefined) {
      const trimmedMath = mathSpan.trim();
      const svg = inlinePictures.get(trimmedMath);
      if (handwritten) {
        const written = handwrittenMath(trimmedMath);
        if (written !== null) {
          parent.append(node('span', written, 'note-inline-math'));
        } else if (svg) {
          const img = document.createElement('img');
          img.className = 'inline-math-svg';
          img.alt = trimmedMath;
          img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
          parent.append(img);
        } else {
          parent.append(node('code', trimmedMath, 'note-inline-code'));
        }
      } else if (svg) {
        const img = document.createElement('img');
        img.className = 'inline-math-svg';
        img.alt = trimmedMath;
        img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
        parent.append(img);
      } else {
        const written = handwrittenMath(trimmedMath);
        parent.append(written === null ? node('code', trimmedMath, 'note-inline-code') : node('span', written, 'note-inline-math'));
      }
    } else if (boldSpan !== undefined) {
      const strong = node('strong', undefined, handwritten ? 'note-highlight' : 'note-strong');
      appendRichInline(strong, boldSpan, { handwritten, inlinePictures });
      parent.append(strong);
    } else if (italicSpan !== undefined) {
      const em = node('em', undefined, 'note-em');
      appendRichInline(em, italicSpan, { handwritten, inlinePictures });
      parent.append(em);
    }
    lastIndex = tokenPattern.lastIndex;
  }
  if (lastIndex < source.length) {
    parent.append(document.createTextNode(source.slice(lastIndex)));
  }
}

function richNode(tag, content, className, options) {
  const element = node(tag, undefined, className);
  appendRichInline(element, content, options);
  return element;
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

function splitTableCells(line) {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|') && !trimmed.endsWith('\\|')) trimmed = trimmed.slice(0, -1);
  const cells = [];
  let current = '';
  let inCode = false;
  let inMath = false;
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (ch === '\\' && i + 1 < trimmed.length) {
      current += trimmed[i + 1];
      i += 1;
      continue;
    }
    if (ch === '`') inCode = !inCode;
    else if (ch === '$' && !inCode) inMath = !inMath;
    if (ch === '|' && !inCode && !inMath) {
      cells.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  return cells;
}

function isMarkdownTable(lines) {
  if (lines.length < 2) return false;
  if (!lines[0].includes('|') || !lines[1].includes('|')) return false;
  const sep = splitTableCells(lines[1]);
  return sep.length >= 2 && sep.every((cell) => /^:?-{2,}:?$/.test(cell));
}

function renderMarkdownTable(lines, inlineOpts) {
  const headers = splitTableCells(lines[0]);
  const alignments = splitTableCells(lines[1]).map((cell) => {
    if (cell.startsWith(':') && cell.endsWith(':')) return 'center';
    if (cell.endsWith(':')) return 'end';
    return 'start';
  });
  const wrap = node('div', undefined, 'note-table-wrap');
  const table = node('table', undefined, 'note-table');
  const thead = node('thead');
  const headRow = node('tr');
  headers.forEach((header, idx) => {
    const th = richNode('th', header, `align-${alignments[idx] || 'start'}`, inlineOpts);
    headRow.append(th);
  });
  thead.append(headRow);
  table.append(thead);
  const tbody = node('tbody');
  for (const rowLine of lines.slice(2)) {
    if (!rowLine.trim() || !rowLine.includes('|')) continue;
    const cells = splitTableCells(rowLine);
    const tr = node('tr');
    headers.forEach((_, idx) => {
      const td = richNode('td', cells[idx] ?? '', `align-${alignments[idx] || 'start'}`, inlineOpts);
      tr.append(td);
    });
    tbody.append(tr);
  }
  table.append(tbody);
  wrap.append(table);
  return wrap;
}

function renderListBlock(lines, ordered, inlineOpts) {
  const list = node(ordered ? 'ol' : 'ul', undefined, ordered ? 'rubric-list note-ordered-list' : 'rubric-list');
  const markerPattern = ordered ? /^\s*\d+[.)]\s+(.*)$/ : /^\s*[-*+]\s+(.*)$/;
  let currentItem = null;
  let currentText = '';
  const flushItem = () => {
    if (currentItem !== null) {
      appendRichInline(currentItem, currentText.trim(), inlineOpts);
      list.append(currentItem);
    }
    currentItem = null;
    currentText = '';
  };
  for (const line of lines) {
    const match = markerPattern.exec(line);
    if (match) {
      flushItem();
      currentItem = node('li');
      currentText = match[1];
    } else if (currentItem !== null) {
      currentText += ` ${line.trim()}`;
    }
  }
  flushItem();
  return list;
}

function renderCalloutBlock(lines, inlineOpts) {
  const stripped = lines.map((line) => line.replace(/^\s*>\s?/, ''));
  const alertMatch = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*(.*)$/i.exec(stripped[0] ?? '');
  const quote = node('blockquote', undefined, 'note-callout');
  if (alertMatch) {
    const kind = alertMatch[1].toUpperCase();
    quote.dataset.callout = kind.toLowerCase();
    quote.append(node('p', labelFor(kind.toLowerCase()), 'note-callout-title'));
    const restFirst = alertMatch[2]?.trim();
    const remaining = [restFirst, ...stripped.slice(1)].filter((line) => line !== undefined && line.trim() !== '');
    if (remaining.length) {
      quote.append(richNode('p', remaining.join('\n'), 'learning-copy', inlineOpts));
    }
  } else {
    quote.append(richNode('p', stripped.join('\n').trim(), 'learning-copy', inlineOpts));
  }
  return quote;
}

/** Splits a note body at its `## Go deeper` heading into the core part and the optional extension part. */
function splitGoDeeper(body) {
  const text = String(body || '');
  const match = /^[ \t]*##[ \t]+Go deeper[ \t]*$/im.exec(text);
  if (!match) return { core: text, deeper: '' };
  return { core: text.slice(0, match.index), deeper: text.slice(match.index + match[0].length).trim() };
}

function renderNoteBody(text, { handwritten = false, math = [], inlineMath = [], diagrams = [], extraDiagrams = [], outlineIdPrefix = '' } = {}) {
  const wrapper = node('div', undefined, handwritten ? 'note-body note-handwritten' : 'note-body');
  const pictures = new Map(math.filter((item) => item?.svg).map((item) => [item.latex, item.svg]));
  const inlinePictures = new Map(inlineMath.filter((item) => item?.svg).map((item) => [item.latex, item.svg]));
  const inlineOpts = { handwritten, inlinePictures };
  const sectionHeadings = [];

  const segments = String(text || '').split(/^```[^\n]*\n([\s\S]*?)^```[ \t]*$/gm);
  for (const [index, segment] of segments.entries()) {
    if (index % 2 === 1) {
      const diagram = node('pre', undefined, 'note-diagram');
      diagram.append(node('code', segment.trimEnd()));
      wrapper.append(diagram);
      continue;
    }
    const blocks = segment
      .replace(/\$\$[\s\S]*?\$\$/g, (displayBlock) => `\n\n${displayBlock.trim()}\n\n`)
      .replace(/^(#{1,4}\s+.+)$/gm, '\n\n$1\n\n')
      .replace(/^[ \t]*(\[\[\s*diagram\s+\d+\s*\]\])[ \t]*$/gim, '\n\n$1\n\n')
      .replace(/^[ \t]*(?:---+|\*\*\*+)[ \t]*$/gm, '\n\n---\n\n')
      .split(/\n{2,}/);
    for (const rawBlock of blocks) {
      const block = rawBlock.trim();
      if (!block) continue;
      const marker = DIAGRAM_MARKER.exec(block);
      if (marker) {
        const figure = diagramFigure(diagrams[Number(marker[1]) - 1], `Diagram ${marker[1]}`);
        if (figure) wrapper.append(figure);
        continue;
      }
      if (block === '---') {
        wrapper.append(node('hr', undefined, 'note-divider'));
        continue;
      }
      const headingMatch = /^(#{1,4})\s+(.+)$/.exec(block);
      if (headingMatch && !block.includes('\n')) {
        const level = headingMatch[1].length;
        const headingText = headingMatch[2].trim();
        const tag = level <= 2 ? 'h4' : level === 3 ? 'h5' : 'h6';
        const className = level <= 2 ? 'note-h2' : level === 3 ? 'note-h3' : 'note-h4';
        const headingEl = richNode(tag, headingText, className, inlineOpts);
        if (!handwritten && level <= 2 && outlineIdPrefix) {
          const anchorId = `${outlineIdPrefix}-sec-${sectionHeadings.length + 1}`;
          headingEl.id = anchorId;
          headingEl.tabIndex = -1;
          sectionHeadings.push({ id: anchorId, label: headingText.replace(/[*`$]/g, '').trim() });
        }
        wrapper.append(headingEl);
        continue;
      }
      if (block.startsWith('$$') && block.endsWith('$$')) {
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
        continue;
      }
      const lines = block.split('\n');
      if (isMarkdownTable(lines)) {
        wrapper.append(renderMarkdownTable(lines, inlineOpts));
      } else if (lines.every((line) => /^\s*>/.test(line))) {
        wrapper.append(renderCalloutBlock(lines, inlineOpts));
      } else if (/^\s*[-*+]\s+/.test(lines[0])) {
        wrapper.append(renderListBlock(lines, false, inlineOpts));
      } else if (/^\s*\d+[.)]\s+/.test(lines[0])) {
        wrapper.append(renderListBlock(lines, true, inlineOpts));
      } else {
        wrapper.append(richNode('p', block, 'learning-copy', inlineOpts));
      }
    }
  }
  if (!handwritten && sectionHeadings.length >= 3) {
    const toc = node('nav', undefined, 'note-toc');
    toc.setAttribute('aria-label', 'Guide sections');
    toc.append(node('span', 'In this chapter', 'note-toc-label'));
    const tocList = node('div', undefined, 'note-toc-links');
    for (const sec of sectionHeadings) {
      const jump = node('button', sec.label, 'note-toc-chip');
      jump.type = 'button';
      jump.addEventListener('click', () => {
        const target = document.getElementById(sec.id);
        target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        target?.focus({ preventScroll: true });
      });
      tocList.append(jump);
    }
    toc.append(tocList);
    wrapper.prepend(toc);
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

const assessmentGenerationDialog = elements['assessment-generation-dialog'];
let assessmentRequest = null;

async function confirmAssessmentGeneration(concept, option) {
  if (study.action || assessmentGenerationDialog.open) return;
  const courseId = study.courseId;
  const request = { courseId, concept, option, shorter: false };
  // A slow answer for a dialog that was closed must not fill in the next one.
  const current = () => assessmentRequest === request && study.courseId === courseId;
  assessmentRequest = request;
  const label = option.kind === 'mock' ? 'timed mock' : 'practice quiz';
  elements['assessment-generation-title'].textContent = `Generate a ${option.count}-question ${label}?`;
  elements['assessment-generation-detail'].textContent = 'Checking course source coverage…';
  elements['assessment-coverage'].replaceChildren();
  elements['assessment-generation-confirm'].hidden = true;
  elements['assessment-generation-confirm'].disabled = true;
  assessmentGenerationDialog.showModal();
  elements['assessment-generation-cancel'].focus();
  try {
    const coverage = await invoke('rede_exam_coverage', { courseId, conceptId: concept.id });
    if (!current()) return;
    const missing = (coverage.topics || []).filter((item) => item.missing);
    const detail = elements['assessment-generation-detail'];
    detail.textContent = coverage.title || `Coverage for “${concept.title}”`;
    const list = elements['assessment-coverage'];
    for (const item of coverage.topics || []) {
      const card = node('article', undefined, `learning-card${item.missing ? ' coverage-missing' : ''}`);
      const passageCount = Array.isArray(item.passages) ? item.passages.length : Number(item.passages) || 0;
      const sourceCount = Array.isArray(item.sources) ? item.sources.length : Number(item.sources) || 0;
      card.append(node('h3', item.topic));
      card.append(node('p', `${passageCount} ${passageCount === 1 ? 'excerpt' : 'excerpts'} · ${sourceCount} ${sourceCount === 1 ? 'source' : 'sources'}${item.missing ? ' · Missing material' : ''}`, 'learning-meta'));
      list.append(card);
    }
    const generate = elements['assessment-generation-confirm'];
    if (!missing.length && coverage.ready) {
      detail.textContent = `${coverage.title || concept.title}. Your lead tutor will write questions and an independent checker will verify the answers. This uses both tutors’ usage allowances.`;
      generate.textContent = `Generate ${option.count} questions`;
      generate.hidden = false;
      generate.disabled = false;
      return;
    }
    if (missing.length === (coverage.topics || []).length) {
      list.append(node('p', 'Add course material before generating this assessment.', 'learning-copy'));
      return;
    }
    request.coverageTopics = (coverage.topics || []).filter((item) => !item.missing).map((item) => item.topic);
    const help = node('p', 'Add material in the Sources control in this course’s chat, or continue with a shorter paper that leaves the missing topics out.', 'learning-copy');
    list.append(help);
    const shorter = surfaceButton('Continue with shorter paper', () => {
      if (!current()) return;
      request.shorter = true;
      elements['assessment-generation-title'].textContent = `Generate a shorter ${label}?`;
      generate.textContent = 'Generate shorter paper';
      generate.hidden = false;
      generate.disabled = false;
      help.textContent = 'The missing topics will be left out of this paper.';
      shorter.hidden = true;
    }, 'primary');
    list.append(shorter);
  } catch (error) {
    if (!current()) return;
    elements['assessment-generation-detail'].textContent = String(error?.message || error);
  }
}

elements['assessment-generation-cancel'].addEventListener('click', () => assessmentGenerationDialog.close());
assessmentGenerationDialog.addEventListener('close', () => { assessmentRequest = null; });
elements['assessment-generation-confirm'].addEventListener('click', () => {
  const request = assessmentRequest;
  assessmentRequest = null;
  assessmentGenerationDialog.close();
  if (!request || request.courseId !== study.courseId) return;
  void changeStudy([{
    type: 'generate_assessment',
    conceptId: request.concept.id,
    assessment: request.option.kind,
    ...(request.shorter && {
      topics: request.coverageTopics,
    }),
  }], {
    pending: request.shorter ? 'Drafting and checking a shorter paper…' : `Drafting and checking ${request.option.count} questions…`,
    success: 'The assessment is ready.',
    applied() { showCoursePane('assessments'); },
  });
});

// One run: the study guide (unless saved), a practice quiz and flashcards. Flashcards are the next step after.
function makeStudyPack(topic, title) {
  void changeStudy([{ type: 'build_study_pack', ...topic }], {
    pending: `Making a study pack for “${title}”: notes, quiz, then flashcards…`,
    success: `Study pack for “${title}” is ready. Review flashcards next.`,
  });
}

function renderRoadmap() {
  const view = study.view;
  const roadmap = view.roadmap ?? [];
  const section = elements['study-roadmap'];
  const list = elements['study-roadmap-items'];
  list.replaceChildren();
  section.hidden = roadmap.length === 0;
  if (!roadmap.length) return;
  const generatedCount = roadmap.filter((item) => item.generated).length;
  elements['study-roadmap-count'].textContent = `${generatedCount} of ${roadmap.length} guides ready`;
  const nextPending = roadmap.find((item) => !item.generated);
  elements['roadmap-generate-next'].hidden = !nextPending;
  elements['roadmap-generate-next'].onclick = () => {
    if (!nextPending) return;
    void changeStudy([{ type: 'generate', subtopic: nextPending.title }], {
      pending: `Writing study guide “${nextPending.title}”…`,
      success: `Study guide “${nextPending.title}” is ready.`,
    });
  };
  for (const [index, item] of roadmap.entries()) {
    const card = node('article', undefined, `learning-card roadmap-card${item.generated ? ' roadmap-card-done' : ''}`);
    card.dataset.subtopic = item.title;
    const header = node('div', undefined, 'learning-row');
    const copy = node('div', undefined, 'roadmap-heading');
    const kicker = node('p', `Topic ${index + 1} · ${item.generated ? 'Generated' : 'Planned'}`, 'learning-kicker');
    copy.append(kicker, node('h3', item.title));
    const action = item.generated && item.conceptId
      ? surfaceButton('Read guide', () => {
        const note = [...elements['study-concepts'].children].find((el) => el.dataset.conceptId === item.conceptId);
        note?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        note?.querySelector('h3')?.focus({ preventScroll: true });
      })
      : surfaceButton('Generate guide', () => {
        void changeStudy([{ type: 'generate', subtopic: item.title }], {
          pending: `Writing study guide “${item.title}”…`,
          success: `Study guide “${item.title}” is ready.`,
        });
      });
    if (!item.generated) action.dataset.guideAction = '';
    header.append(copy, action);
    if (!item.generated) {
      header.append(packButton({ subtopic: item.title }, item.title));
    }
    card.append(header);
    if (item.summary) {
      card.append(richNode('p', item.summary, 'learning-copy'));
    }
    if (item.subtopics?.length) {
      const subList = node('ul', undefined, 'roadmap-subtopics');
      for (const sub of item.subtopics) {
        subList.append(richNode('li', sub));
      }
      card.append(subList);
    }
    list.append(card);
  }
}

function renderNotes(previousConcepts) {
  const view = study.view;
  const next = view.next;
  const concepts = elements['study-concepts'];
  const nextAction = elements['study-next-action'];
  elements['study-next'].hidden = !next;
  if (next) {
    elements['study-next-title'].textContent = next.title;
    elements['study-next-description'].textContent = next.description;
    nextAction.hidden = false;
    nextAction.toggleAttribute('data-guide-action', !!next.roadmapSubtopic);
    nextAction.disabled = false;
    nextAction.textContent = next.roadmapSubtopic ? 'Generate guide' : studyActionLabel(view);
    nextAction.onclick = () => {
      if (next.roadmapSubtopic) {
        void changeStudy([{ type: 'generate', subtopic: next.roadmapSubtopic }], {
          pending: `Writing study guide “${next.roadmapSubtopic}”…`,
          success: `Study guide “${next.roadmapSubtopic}” is ready.`,
        });
      } else {
        openStudyRecommendation(view);
      }
    };
  }
  elements['study-notes'].hidden = false;
  elements['study-concept-count'].textContent = `${view.concepts.length} ${view.concepts.length === 1 ? 'guide' : 'guides'}`;
  elements['study-notes-pdf-actions'].hidden = view.concepts.length === 0;
  // Keep the open sections and keyboard focus in guides the learner is reading.
  const appendOnly = previousConcepts?.length && previousConcepts.every((item, index) =>
    concepts.children[index]?.dataset.conceptId === item.id &&
    JSON.stringify(view.concepts[index]) === JSON.stringify(item));
  if (!appendOnly) concepts.replaceChildren();
  if (!view.concepts.length) {
    const emptyMsg = view.roadmap?.length
      ? 'Choose a roadmap topic to create its study guide. You can request an assessment after the guide is ready.'
      : 'Plan a roadmap or generate the first guide from course setup.';
    concepts.append(emptyCard('No guides ready yet', emptyMsg));
    return;
  }
  for (const concept of view.concepts.slice(appendOnly ? previousConcepts.length : 0)) {
    const card = node('article', undefined, 'learning-card study-note-card');
    card.dataset.conceptId = concept.id;
    const title = node('h3', concept.title);
    title.tabIndex = -1;
    const summaryBox = node('div', undefined, 'note-summary-banner');
    summaryBox.append(
      node('p', 'Overview', 'note-summary-label'),
      richNode('p', concept.summary, 'learning-copy', {
        inlinePictures: new Map((concept.inlineMath ?? []).filter((m) => m?.svg).map((m) => [m.latex, m.svg])),
      }),
    );
    card.append(title, summaryBox);
    const diagrams = concept.diagrams || [];
    const placed = placedDiagrams(concept.body, concept.example);
    const unplaced = diagrams.map((_, index) => index + 1).filter((number) => !placed.has(number));
    const { core, deeper } = splitGoDeeper(concept.body);
    if (core || unplaced.length) {
      card.append(renderNoteBody(core, {
        math: concept.bodyMath ?? [],
        inlineMath: concept.inlineMath ?? [],
        diagrams,
        extraDiagrams: unplaced,
        outlineIdPrefix: `concept-${concept.id}`,
      }));
    }
    if (concept.formulas?.length) {
      card.append(renderFormulaCards(concept.formulas));
    }
    if (concept.example) {
      const example = node('section', undefined, 'note-worked-example');
      example.append(
        node('h4', 'Worked examples', 'note-worked-title'),
        renderNoteBody(concept.example, {
          handwritten: true,
          math: concept.exampleMath ?? [],
          inlineMath: concept.exampleInlineMath ?? [],
          diagrams,
        }),
      );
      card.append(example);
    }
    if (deeper) {
      const more = node('details', undefined, 'note-go-deeper');
      more.append(
        node('summary', 'Go deeper', 'note-go-deeper-title'),
        renderNoteBody(deeper, {
          math: concept.bodyMath ?? [],
          inlineMath: concept.inlineMath ?? [],
          diagrams,
        }),
      );
      card.append(more);
    }
    if (concept.example && concept.practiceDirection) {
      const practice = node('section', undefined, 'note-worked-example');
      practice.append(
        node('h4', 'Class exercise', 'note-worked-title'),
        node('p', concept.practiceDirection, 'learning-copy'),
      );
      card.append(practice);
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
      surfaceButton('Make flashcards', () => makeFlashcards(concept)),
      surfaceButton('Review flashcards', () => void openFlashcards(concept.id)),
      packButton({ conceptId: concept.id }, concept.title),
      surfaceButton('Mark studied', () => {
        void changeStudy([{ type: 'record_study', conceptId: concept.id }], {
          pending: 'Recording study…',
          success: 'Study recorded.',
        });
      }),
    );
    for (const option of concept.assessmentOptions ?? []) {
      const label = option.kind === 'mock' ? 'Generate timed mock' : 'Generate practice quiz';
      buttons.append(surfaceButton(label, () => confirmAssessmentGeneration(concept, option)));
    }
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
    },
    // Only now: the pane is inert, and takes no focus, until the action has settled.
  }).then((started) => { if (started) document.getElementById('assessment-attempt-title')?.focus(); });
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
    const empty = emptyCard('No assessments yet', 'Open a study guide in the Study tab to request a quiz or timed mock.');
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
    card.append(node(
      'p',
      activity.allowedHelp ? 'Counts toward progress only if you don’t use help.' : 'Counts toward progress.',
      'learning-meta assessment-impact',
    ));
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

// D-002: answer status badge and the "How we checked this" dialog. The view carries only the
// status and check labels, never the key or the checker's answer.
const answerStatusText = {
  verified: ['Verified', 'An independent checker solved this question without the answer key and reached the same answer.'],
  disputed: ['Disputed', 'The independent checker reached a different answer, and the question has not been replaced yet.'],
  unkeyed: ['Reviewed by rubric', 'This question has no fixed answer key. Your answer is graded against its criteria.'],
  unchecked: ['Not blind-checked', 'This question was saved without an independent blind solve.'],
};
const answerChecksDialog = elements['answer-checks-dialog'];
elements['answer-checks-close'].addEventListener('click', () => answerChecksDialog.close());

function openAnswerChecks(answerStatus, number) {
  const [label, detail] = answerStatusText[answerStatus.status] ?? answerStatusText.unchecked;
  elements['answer-checks-title'].textContent = `How we checked question ${number}`;
  elements['answer-checks-detail'].textContent = `${label}. ${detail}`;
  const list = elements['answer-checks-list'];
  list.replaceChildren(...answerStatus.checks.map((check) => {
    const item = node('li', check.label, 'answer-check');
    item.dataset.passed = String(check.passed);
    item.prepend(node('span', check.passed ? 'Passed · ' : 'Not passed · ', 'answer-check-mark'));
    return item;
  }));
  answerChecksDialog.showModal();
}

function answerStatusRow(question, number) {
  const answerStatus = question.answerStatus;
  if (!answerStatus) return null;
  const row = node('div', undefined, 'answer-status-row');
  const [label] = answerStatusText[answerStatus.status] ?? answerStatusText.unchecked;
  const badge = node('span', label, 'answer-status');
  badge.dataset.status = answerStatus.status;
  const how = node('button', 'How we checked this', 'button button-secondary answer-status-how');
  how.type = 'button';
  how.addEventListener('click', () => openAnswerChecks(answerStatus, number));
  row.append(badge, how);
  return row;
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
    const label = richNode('legend', `${index + 1}. ${question.prompt}`);
    field.append(label);
    const questionFigure = diagramFigure({ svg: question.diagramSvg }, `Diagram for question ${index + 1}`);
    if (questionFigure) field.append(questionFigure);
    field.append(node('p', points, 'learning-meta'));
    const statusRow = answerStatusRow(question, index + 1);
    if (statusRow) field.append(statusRow);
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
        option.append(input, richNode('span', choice));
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
      item.append(richNode('h5', question.prompt));
      const figure = diagramFigure({ svg: question.diagramSvg }, 'Question diagram');
      if (figure) item.append(figure);
      const statusRow = answerStatusRow(question, activity.questions.indexOf(question) + 1);
      if (statusRow) item.append(statusRow);
      if (attempt.status !== 'in_progress' && Array.isArray(question.evidence)) {
        for (const evidence of question.evidence) {
          const evidenceButton = surfaceButton(`Based on: ${evidence.title || 'Course source'}${evidence.section ? `, ${evidence.section}` : ''}`, async () => {
            evidenceButton.disabled = true;
            try {
              const opened = await invoke('rede_citation_open', {
                courseId: study.courseId,
                sourceId: evidence.sourceId,
                revision: evidence.revision,
                position: evidence.position,
              });
              let passage = item.querySelector(`[data-evidence-index="${question.evidence.indexOf(evidence)}"]`);
              if (!passage) {
                passage = node('div', undefined, 'learning-copy');
                passage.dataset.evidenceIndex = String(question.evidence.indexOf(evidence));
                evidenceButton.after(passage);
              }
              const status = opened?.status === 'removed' ? 'This source was removed.' : opened?.status === 'changed' ? 'This source changed. This is the original passage.' : '';
              passage.replaceChildren();
              if (status) passage.append(node('p', status));
              const title = [opened?.title || evidence.title, opened?.section || evidence.section].filter(Boolean).join(', ');
              if (title) passage.append(node('p', title));
              if (opened?.status !== 'removed') passage.append(node('p', opened?.text || ''));
            } catch (error) {
              evidenceButton.after(node('p', String(error?.message || error), 'learning-copy'));
            } finally {
              evidenceButton.disabled = false;
            }
          });
          evidenceButton.classList.add('evidence-link');
          item.append(evidenceButton);
        }
      }
    }
    item.append(node('p', score, 'learning-kicker'), renderNoteBody(feedback.message));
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

/** D-001: "You're 62% ready for <course>" plus the topic that would raise it most, or null without a live exam. */
function examReadinessText(readiness, courseTitle) {
  if (readiness?.status !== 'ready') return null;
  const focus = readiness.boost
    ? `Work on ${readiness.boost.name} next: up to ${readiness.boost.gain} more points.`
    : readiness.percent === 100 ? 'Every topic is mastered. Keep up your reviews.' : '';
  return { line: `You're ${readiness.percent}% ready for ${courseTitle}`, focus };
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
  // With an exam date the exam readiness score is the headline number; the guides-mastered share would contradict it.
  const examPercent = typeof readiness.exam?.percent === 'number' ? readiness.exam.percent : null;
  const shownPercent = examPercent ?? readiness.percent;
  const shownLabel = examPercent === null ? 'Current readiness' : 'Exam readiness';
  actual.append(node('strong', `${shownPercent}%`), node('span', shownLabel));
  target.append(node('strong', `${readiness.targetPercent}%`), node('span', 'Target score'));
  coverage.append(node('strong', `${readiness.covered} / ${readiness.total}`), node('span', 'Guides mastered'));
  metrics.append(actual, target, coverage);
  if (readiness.roadmapTotal) {
    const planned = node('div');
    planned.append(node('strong', `${readiness.roadmapGenerated ?? 0} / ${readiness.roadmapTotal}`), node('span', 'Roadmap generated'));
    metrics.append(planned);
  }
  const progress = node('progress');
  progress.max = 100;
  progress.value = shownPercent;
  progress.setAttribute('aria-label', shownLabel);
  card.append(metrics, progress);
  const examScore = examReadinessText(readiness.exam, state.currentCourse?.title ?? view.title);
  if (examScore) {
    const score = node('div', undefined, 'exam-readiness');
    score.id = 'readiness-exam-score';
    score.append(node('h3', examScore.line));
    if (examScore.focus) score.append(node('p', examScore.focus, 'learning-copy'));
    card.prepend(score);
  }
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
    if (state.transitioning) return;
    if (state.location === 'chat') {
      showWorkspace(pane);
      return;
    }
    if (pane === study.pane || study.action) return;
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
elements['roadmap-replan'].addEventListener('click', () => {
  void changeStudy([{ type: 'plan_roadmap' }], {
    pending: 'Planning up to three study topics…',
    success: 'Course roadmap is ready.',
  });
});
let lastConfigureSubmitter = null;
for (const id of ['study-save', 'study-plan-roadmap', 'study-generate']) {
  elements[id].addEventListener('click', () => { lastConfigureSubmitter = id; });
}
elements['study-configure'].addEventListener('submit', (event) => {
  event.preventDefault();
  const submitterId = event.submitter?.id ?? lastConfigureSubmitter;
  lastConfigureSubmitter = null;
  const generate = submitterId === 'study-generate';
  const planRoadmap = submitterId === 'study-plan-roadmap';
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
  if (planRoadmap) actions.push({ type: 'plan_roadmap' });
  else if (generate) actions.push({ type: 'generate' });
  const pending = planRoadmap
    ? 'Planning up to three study topics…'
    : generate
      ? 'Preparing the study guide…'
      : 'Saving course setup…';
  const success = planRoadmap
    ? 'Course roadmap is ready.'
    : generate
      ? 'Study guide is ready.'
      : 'Course setup saved.';
  void changeStudy(actions, {
    pending,
    success,
    setup: true,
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
// Paste (Dev Mode, A-014). Pictures take the same path as picked files, so the Rust side re-checks type, size and
// metadata; this code only forwards them. Text is held back only when it looks like an outline.
let pendingOutline = null;

function pastedImageFiles(clipboard) {
  const files = [];
  for (const item of clipboard.items ?? []) {
    if (item.kind !== 'file' || !item.type.startsWith('image/')) continue;
    const file = item.getAsFile();
    if (!file) continue;
    // The clipboard names every picture "image.png"; a distinct name keeps the stored list readable.
    const extension = item.type === 'image/jpeg' ? 'jpg' : item.type.split('/')[1];
    files.push(new File([file], `pasted-image-${study.courseImages.length + files.length + 1}.${extension}`, { type: item.type }));
  }
  return files;
}

function hideOutlineCheck() {
  pendingOutline = null;
  elements['study-outline-check'].hidden = true;
}

function refreshOutlineSummary() {
  const outline = parseOutline({ text: elements['study-outline-text'].value });
  elements['study-outline-summary'].textContent = outlineSummary(outline);
  elements['study-outline-use'].disabled = outline.modules.length === 0;
}

function showOutlineCheck(pending) {
  pendingOutline = pending;
  elements['study-outline-text'].value = outlineToText(parseOutline(pending));
  elements['study-outline-check'].hidden = false;
  refreshOutlineSummary();
  elements['study-outline-title'].focus();
}

async function attachPastedImages(files) {
  const courseId = study.courseId;
  surfaceStatus('study', 'Attaching pasted picture…');
  try {
    const uploaded = await uploadSelectedImages(files, study.courseImages.length);
    if (study.courseId !== courseId) return;
    study.courseImages = [...study.courseImages, ...uploaded];
    renderCourseImageList();
    surfaceStatus('study', 'Pasted picture attached. Save setup or generate your study plan to keep it with this course.');
  } catch (error) {
    if (study.courseId !== courseId) return;
    surfaceStatus('study', operationError(error, 'Couldn’t attach the pasted picture.'), { error: true });
  }
}

elements['study-configure'].addEventListener('paste', (event) => {
  const clipboard = event.clipboardData;
  if (!clipboard) return;
  const images = pastedImageFiles(clipboard);
  if (images.length) {
    event.preventDefault();
    void attachPastedImages(images);
    return;
  }
  if (event.target !== elements['study-syllabus']) return;
  const input = { text: clipboard.getData('text/plain'), html: clipboard.getData('text/html') || undefined };
  if (!looksLikeOutline(input)) return; // plain text lands in the box exactly as the browser pastes it
  event.preventDefault();
  showOutlineCheck(input);
});
elements['study-outline-text'].addEventListener('input', refreshOutlineSummary);
elements['study-outline-use'].addEventListener('click', () => {
  const outline = parseOutline({ text: elements['study-outline-text'].value });
  if (!outline.modules.length) return;
  // The roadmap planner groups the syllabus into study topics, so the confirmed outline goes there, visibly and editable.
  const box = elements['study-syllabus'];
  const existing = box.value.trim();
  box.value = existing ? `${existing}\n\n${outlineToText(outline)}` : outlineToText(outline);
  hideOutlineCheck();
  surfaceStatus('study', 'Outline added to the syllabus. Save setup or plan the roadmap to turn it into study topics.');
  box.focus();
});
elements['study-outline-cancel'].addEventListener('click', () => {
  const box = elements['study-syllabus'];
  if (pendingOutline) box.setRangeText(pendingOutline.text, box.selectionStart, box.selectionEnd, 'end');
  hideOutlineCheck();
  box.focus();
});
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

'use strict';

const elements = Object.fromEntries(
  [...document.querySelectorAll('[id]')].map((element) => [element.id, element]),
);
const iconPaths = {
  chat: '<path d="M5 5h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-7l-5 4v-4H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2Z"/><path d="M8 10h8m-8 3h5"/>',
  chevron: '<path d="m9 5 7 7-7 7"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  council: '<circle cx="12" cy="7" r="3"/><path d="M7 20v-2a5 5 0 0 1 10 0v2M4 18v-2a4 4 0 0 1 2-3.5M20 18v-2a4 4 0 0 0-2-3.5"/>',
  panel: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  today: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v4m10-4v4M3 10h18m-14 5h4"/>',
};

const state = {
  courses: [],
  currentCourse: null,
  location: 'chat',
  coursesLoaded: false,
  listRequest: 0,
  todayRequest: 0,
  todayRecommendation: null,
  reminderRequest: 0,
  reminders: [],
  draftRequest: 0,
  draftLoaded: false,
  savedContent: '',
  updatedAt: null,
  savePromise: null,
  createPromise: null,
  transitioning: false,
  closePending: false,
};
const draftInput = elements['draft-content'];
const createDialog = elements['create-dialog'];
const dirtyDialog = elements['dirty-dialog'];

// The course list's status panel lives in the Today view, which is hidden while Chat shows.
// Chat gets its own panel in the same status-panel pattern, so a load error stays visible there.
function buildChatStatus() {
  const panel = document.createElement('div');
  panel.id = 'chat-status';
  panel.className = 'status-panel';
  panel.setAttribute('aria-live', 'polite');
  panel.hidden = true;
  const message = document.createElement('span');
  message.id = 'chat-message';
  message.tabIndex = -1;
  const retry = document.createElement('button');
  retry.type = 'button';
  retry.id = 'retry-chat';
  retry.className = 'button button-secondary';
  retry.textContent = 'Try again';
  retry.hidden = true;
  panel.append(message, retry);
  elements['chat-pane-root'].before(panel);
  Object.assign(elements, { 'chat-status': panel, 'chat-message': message, 'retry-chat': retry });
}
buildChatStatus();

function setIcon(element, name) {
  element.dataset.icon = name;
  element.setAttribute('aria-hidden', 'true');
  element.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" focusable="false">${iconPaths[name]}</svg>`;
  return element;
}

function icon(name, className) {
  const element = document.createElement('span');
  if (className) element.className = className;
  return setIcon(element, name);
}

function invoke(command, args) {
  // The reusable workbench stays mounted while closed.
  if (embeddedCourse && command === 'council_pending' && !window.frameElement?.closest('dialog')?.open)
    return Promise.resolve([]);
  return window.__TAURI__.core.invoke(command, args);
}

function isDirty() {
  return state.draftLoaded && !draftInput.readOnly && draftInput.value !== state.savedContent;
}

// A course's conversation and its workspace panes share one row of tabs.
function markCourseTab() {
  const current = state.location === 'chat' ? 'chat' : study.pane;
  for (const tab of elements['course-tabs'].children) {
    if (tab.id === `tab-${current}`) tab.setAttribute('aria-current', 'page');
    else tab.removeAttribute('aria-current');
  }
}

function updateLocation() {
  const pageTitles = { council: 'Council', chat: 'Chat' };
  const title = state.currentCourse?.title ?? pageTitles[state.location] ?? 'Today';
  if (embeddedCourse) elements['course-switch'].value = state.currentCourse?.id || '';
  elements['location-title'].textContent = title;
  elements['location-title'].title = title;
  elements['course-tabs'].hidden = !state.currentCourse;
  elements['chat-goal-slot'].hidden = state.location !== 'chat';
  markCourseTab();
  // council.js loads after this file; its hook is absent until then.
  globalThis.syncCouncilPresence?.();
  for (const page of ['today', 'chat', 'council']) {
    const button = elements[`nav-${page}`];
    if (page === state.location && !state.currentCourse) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  }

  for (const button of elements['course-navigation'].querySelectorAll('button')) {
    if (button.dataset.courseId === state.currentCourse?.id) {
      button.setAttribute('aria-current', 'page');
    } else {
      button.removeAttribute('aria-current');
    }
  }
}

function renderCourses() {
  if (embeddedCourse) {
    elements['course-switch'].replaceChildren(
      new Option('Select course', ''),
      ...state.courses.map(course => new Option(course.title, course.id)),
    );
    elements['course-switch'].firstElementChild.disabled = true;
    elements['course-switch'].value = state.currentCourse?.id || '';
  }
  const navigation = elements['course-navigation'];
  const grid = elements['course-grid'];
  const focusedCourse = document.activeElement?.dataset.courseId;
  const focusedContainer = grid.contains(document.activeElement) ? grid : navigation;
  navigation.replaceChildren();
  grid.replaceChildren();

  if (state.coursesLoaded && state.courses.length === 0) {
    const note = document.createElement('p');
    note.className = 'nav-note';
    note.textContent = 'No courses yet';
    navigation.append(note);
  }

  for (const course of state.courses) {
    const navButton = document.createElement('button');
    navButton.type = 'button';
    navButton.className = 'nav-item';
    navButton.dataset.courseId = course.id;
    navButton.title = course.title;
    const navTitle = document.createElement('span');
    navTitle.className = 'course-nav-title';
    navTitle.textContent = course.title;
    // Shown in place of the title while the sidebar is an icon rail.
    const initial = document.createElement('span');
    initial.className = 'course-nav-initial';
    initial.setAttribute('aria-hidden', 'true');
    initial.textContent = [...course.title][0]?.toUpperCase() ?? '';
    navButton.append(initial, navTitle);
    navButton.addEventListener('click', () => openCourse(course.id));
    navigation.append(navButton);

    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'course-row';
    row.dataset.courseId = course.id;
    const title = document.createElement('span');
    title.className = 'course-row-title';
    title.textContent = course.title;
    const meta = document.createElement('span');
    meta.className = 'course-row-meta';
    meta.textContent = course.hasDraft ? 'Draft saved' : 'Ready to start';
    row.append(title, meta);
    row.addEventListener('click', () => openCourse(course.id));
    grid.append(row);
  }

  if (focusedCourse) {
    [...focusedContainer.children]
      .find((button) => button.dataset.courseId === focusedCourse)?.focus({ preventScroll: true });
  }

  elements['course-section'].hidden = state.courses.length === 0;
  elements['course-count'].textContent = `${state.courses.length} ${state.courses.length === 1 ? 'course' : 'courses'}`;
  renderTodayHero();
  updateLocation();
}

function renderTodayHero() {
  const recommendation = state.todayRecommendation;
  const current = recommendation?.course ?? state.courses[0];
  elements['today-hero'].hidden = !state.coursesLoaded && !current;
  elements['hero-label'].textContent = current ? 'Continue learning' : 'Your workspace';
  elements['hero-title'].textContent = current?.title ?? 'Make a little space to learn.';
  elements['hero-next-title'].textContent = recommendation?.title ?? '';
  elements['hero-next-title'].hidden = !recommendation;
  elements['hero-description'].textContent = recommendation?.description ?? (current
    ? (current.hasDraft ? 'Your saved draft is ready to pick up.' : 'Open the workspace to start your first draft.')
    : 'Create a course to start keeping notes and ideas in one place.');
  elements['hero-urgency'].textContent = recommendation?.urgency ?? '';
  elements['hero-urgency'].hidden = !recommendation?.urgency;
  const readiness = recommendation?.readiness;
  elements['hero-readiness'].textContent = readiness ? [`${readiness.line}.`, readiness.focus].filter(Boolean).join(' ') : '';
  elements['hero-readiness'].hidden = !readiness;
  elements['hero-action'].textContent = recommendation?.actionLabel ?? (current ? 'Open course' : 'Create a course');
}

// Reminders (D-003): due reviews, flashcards due, an exam under 14 days away and a streak at risk, computed by
// the app from the local workspace. Each id carries its day and count, so a dismissal holds until that changes.
async function loadReminders() {
  const request = ++state.reminderRequest;
  let reminders;
  try {
    reminders = await invoke('today_reminders', { utcOffsetMinutes: -new Date().getTimezoneOffset() });
  } catch {
    reminders = [];
  }
  if (request !== state.reminderRequest) return;
  state.reminders = reminders;
  renderReminders();
}

function renderReminders() {
  const list = elements['reminder-list'];
  const focusedId = list.contains(document.activeElement) ? document.activeElement.closest('li')?.dataset.reminderId : null;
  list.replaceChildren(...state.reminders.map((reminder) => {
    const item = document.createElement('li');
    item.className = 'reminder-card';
    item.dataset.reminderId = reminder.id;
    const copy = document.createElement('div');
    copy.className = 'reminder-copy';
    const title = document.createElement('p');
    title.className = 'reminder-title';
    title.textContent = reminder.title;
    const detail = document.createElement('p');
    detail.className = 'reminder-detail';
    detail.textContent = reminder.detail;
    copy.append(title, detail);
    const action = document.createElement('button');
    action.type = 'button';
    action.className = 'button button-secondary reminder-action';
    action.textContent = reminder.actionLabel;
    action.addEventListener('click', () => void openReminder(reminder));
    const dismiss = document.createElement('button');
    dismiss.type = 'button';
    dismiss.className = 'icon-button reminder-dismiss';
    dismiss.setAttribute('aria-label', `Dismiss: ${reminder.title}`);
    dismiss.title = 'Dismiss';
    dismiss.append(icon('close'));
    dismiss.addEventListener('click', () => void dismissReminder(reminder.id));
    item.append(copy, action, dismiss);
    return item;
  }));
  elements['reminder-section'].hidden = state.reminders.length === 0;
  if (focusedId) list.querySelector(`[data-reminder-id="${CSS.escape(focusedId)}"] .reminder-action`)?.focus();
}

async function dismissReminder(id) {
  const index = state.reminders.findIndex((reminder) => reminder.id === id);
  if (index < 0) return;
  try {
    await invoke('dismiss_reminder', { id });
  } catch {
    return;
  }
  state.reminders = state.reminders.filter((reminder) => reminder.id !== id);
  renderReminders();
  // Keep keyboard focus in the list: the next reminder's action, else the previous one's, else the page title.
  const buttons = elements['reminder-list'].querySelectorAll('.reminder-action');
  (buttons[index] ?? buttons[index - 1] ?? elements['today-title']).focus();
}

async function openReminder(reminder) {
  const { action } = reminder;
  if (action.view === 'next') {
    elements['hero-action'].click();
    return;
  }
  await openCourse(action.courseId);
  if (state.currentCourse?.id !== action.courseId) return;
  // A course opens on its conversation; what is due is worked through in Study.
  showWorkspace('study');
  if (action.view === 'flashcards') await openFlashcards(action.conceptId);
}

function showCourseListStatus(message, canRetry = false) {
  elements['today-message'].textContent = message;
  elements['today-status'].hidden = !message;
  elements['retry-courses'].hidden = !canRetry;
  elements['chat-message'].textContent = message;
  elements['chat-status'].hidden = !message;
  elements['chat-status'].dataset.tone = canRetry ? 'error' : '';
  elements['retry-chat'].hidden = !canRetry;
}

async function loadCourses() {
  const request = ++state.listRequest;
  if (!state.coursesLoaded && state.courses.length === 0) showCourseListStatus('Loading your courses…');
  try {
    const courses = await invoke('list_courses');
    if (request !== state.listRequest) return;
    state.courses = courses;
    state.coursesLoaded = true;
    showCourseListStatus('');
    renderCourses();
    if (state.location === 'today') {
      void refreshTodayRecommendation();
      void loadReminders();
    }
  } catch {
    if (request !== state.listRequest) return;
    showCourseListStatus('Couldn’t load your courses.', true);
  }
}

function rememberCourse(course) {
  state.courses = [course, ...state.courses.filter(({ id }) => id !== course.id)];
  renderCourses();
  if (!state.coursesLoaded) void loadCourses();
}

function setDraftStatus(message, tone = '') {
  const status = elements['draft-status'];
  if (status.textContent !== message) status.textContent = message;
  status.dataset.tone = tone;
}

function showTimestamp(label) {
  const date = new Date(state.updatedAt);
  const time = Number.isNaN(date.getTime()) ? '' : new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(date);
  setDraftStatus(time ? `${label} · ${time}` : label, 'saved');
}

function updateEditorControls() {
  const words = draftInput.value.trim().match(/\S+/g)?.length ?? 0;
  elements['word-count'].textContent = `${words} ${words === 1 ? 'word' : 'words'}`;
  elements['save-draft'].setAttribute('aria-disabled', String(!isDirty() || Boolean(state.savePromise)));
}

async function loadDraft(courseId) {
  const request = ++state.draftRequest;
  state.draftLoaded = false;
  state.savedContent = '';
  state.updatedAt = null;
  draftInput.value = '';
  draftInput.readOnly = true;
  elements['editor-body'].hidden = true;
  elements['draft-load-error'].hidden = true;
  setDraftStatus('Loading draft…');
  updateEditorControls();

  try {
    const [draft, canEdit] = await Promise.all([
      invoke('load_draft', { courseId }),
      closeConfirmationReady,
    ]);
    if (request !== state.draftRequest) return;
    draftInput.value = draft.content;
    state.savedContent = draftInput.value;
    state.updatedAt = draft.updatedAt;
    state.draftLoaded = true;
    draftInput.readOnly = !canEdit;
    elements['editor-body'].hidden = false;
    if (!canEdit) {
      setDraftStatus('Draft is read-only. Restart rede to resume editing.', 'error');
    } else if (draft.updatedAt) {
      showTimestamp('Restored saved draft');
    } else {
      setDraftStatus('No draft saved yet');
    }
    updateEditorControls();
  } catch {
    if (request !== state.draftRequest) return;
    setDraftStatus('Couldn’t load this draft.', 'error');
    elements['draft-load-error'].hidden = false;
  }
}

function showOnly(view) {
  for (const name of ['today', 'course', 'council', 'chat']) elements[`${name}-view`].hidden = name !== view;
  updateLocation();
  window.scrollTo(0, 0);
}

// Everything the app holds about the open course, or nothing. The course's draft and study work stay loaded while its
// conversation shows, so switching tabs does not ask to save the draft or lose the learner's place.
function setCurrentCourse(course) {
  resetStudy(course?.id ?? null);
  state.currentCourse = course;
  state.draftLoaded = false;
  if (course) {
    elements['course-title'].textContent = course.title;
    void loadDraft(course.id);
  } else {
    ++state.draftRequest;
  }
}

/** Opens a course: on its conversation, or on its recommended next step in Study. */
function showCourse(course, openNext = false) {
  setCurrentCourse(course);
  if (!openNext) {
    showConversation();
    return;
  }
  showWorkspace('study');
  void study.loading?.then((view) => {
    if (view && study.view === view && study.pane === 'study') openStudyRecommendation(view);
  });
}

/** Shows one of the open course's workspace panes. */
function showWorkspace(pane) {
  state.location = 'course';
  showOnly('course');
  showCoursePane(pane);
}

function showToday() {
  setCurrentCourse(null);
  state.location = 'today';
  showOnly('today');
  elements['today-title'].focus();
  void refreshTodayRecommendation();
  void loadReminders();
}

/** Shows the open course's conversation, or the general one when no course is open. */
function showConversation() {
  state.location = 'chat';
  clearInterval(study.timer);
  // The agent may change the course from here, so Study reads it again when it is next shown.
  study.stale = true;
  elements['chat-title'].textContent = state.currentCourse?.title ?? 'Chat';
  showOnly('chat');
  elements['chat-title'].focus();
  mountChatPane();
}

function showChat() {
  setCurrentCourse(null);
  showConversation();
}

// The Chat pane is a React island (chat-pane/chat-pane.js, built from apps/desktop/chat-pane). The first call mounts it;
// each call names the conversation to show and re-reads it.
function mountChatPane() {
  window.TutorioChatPane?.mount(elements['chat-pane-root'], {
    courseId: state.currentCourse?.id ?? null,
    header: elements['chat-goal-slot'],
    onOpenCourse: openCourse,
    onCreateCourse: openCreate,
  });
}

function saveDraft() {
  if (state.savePromise) return state.savePromise;
  if (!isDirty()) return Promise.resolve(true);

  const content = draftInput.value;
  const course = state.currentCourse;
  setDraftStatus('Saving draft…');
  state.savePromise = Promise.resolve()
    .then(() => invoke('save_draft', { courseId: course.id, content }))
    .then((draft) => {
      state.savedContent = content;
      state.updatedAt = draft.updatedAt;
      state.currentCourse = { ...course, updatedAt: draft.updatedAt, hasDraft: true };
      rememberCourse(state.currentCourse);
      if (isDirty()) {
        setDraftStatus('Unsaved changes', 'dirty');
      } else {
        showTimestamp('Draft saved');
      }
      return true;
    })
    .catch(() => {
      setDraftStatus('Couldn’t save your draft. Try saving again.', 'error');
      return false;
    })
    .finally(() => {
      state.savePromise = null;
      updateEditorControls();
    });
  updateEditorControls();
  return state.savePromise;
}

async function allowDeparture() {
  if (state.savePromise) await state.savePromise;
  if (!isDirty()) return true;

  const activeElement = document.activeElement;
  const decision = await new Promise((resolve) => {
    const listeners = new AbortController();
    const finish = (answer) => {
      listeners.abort();
      dirtyDialog.close();
      resolve(answer);
    };
    dirtyDialog.addEventListener('click', (event) => {
      const answer = event.target.closest('[data-decision]')?.dataset.decision;
      if (answer) finish(answer);
    }, { signal: listeners.signal });
    dirtyDialog.addEventListener('cancel', (event) => {
      event.preventDefault();
      finish('keep');
    }, { signal: listeners.signal });
    dirtyDialog.showModal();
  });
  if (decision === 'discard') return true;
  if (decision === 'save') {
    const saved = await saveDraft();
    if (saved && !isDirty()) return true;
    if (createDialog.open) {
      setCreateError('Your draft could not be saved. Try again or cancel to return to the draft.');
      elements['submit-create'].focus();
    } else {
      showWorkspace('draft');
    }
  } else if (state.location === 'chat') {
    showWorkspace('draft');
  } else {
    activeElement?.focus();
  }
  return false;
}

async function transition(action, { keepsDraft = false } = {}) {
  if (state.transitioning) return;
  state.transitioning = true;
  try {
    if (!await prepareStudyDeparture() || (!keepsDraft && !await allowDeparture())) return false;
    await action();
    return true;
  } finally {
    state.transitioning = false;
    if (state.closePending) {
      state.closePending = false;
      void requestClose();
    }
  }
}

function openCourse(courseId, openNext = false) {
  if (courseId === state.currentCourse?.id) {
    if (state.location !== 'chat') return openConversation();
    return Promise.resolve();
  }
  return transition(() => {
    const course = state.courses.find(({ id }) => id === courseId);
    if (course) showCourse(course, openNext);
  });
}

/** From a workspace pane to the same course's conversation: answers in progress are saved, the draft stays as it is. */
function openConversation() {
  return transition(showConversation, { keepsDraft: true });
}

function openCreate() {
  if (createDialog.open || state.transitioning) return;
  elements['create-form'].reset();
  setCreateError('');
  createDialog.showModal();
}

function setCreateError(message) {
  const error = elements['create-error'];
  error.textContent = message;
  error.hidden = !message;
}

function setCreating(creating) {
  elements['course-name'].readOnly = creating;
  for (const id of ['submit-create', 'cancel-create', 'close-create']) {
    elements[id].disabled = creating;
  }
  elements['submit-create'].textContent = creating ? 'Creating…' : 'Create course';
}

async function createCourse(event) {
  event.preventDefault();
  if (state.createPromise || state.transitioning) return;
  const title = elements['course-name'].value.trim();
  if (!title) {
    setCreateError('Enter a course name.');
    elements['course-name'].focus();
    return;
  }

  await transition(async () => {
    setCreateError('');
    setCreating(true);
    state.createPromise = Promise.resolve().then(() => invoke('create_course', { title }));
    try {
      const course = await state.createPromise;
      createDialog.close();
      rememberCourse(course);
      showCourse(course);
    } catch {
      setCreateError('Couldn’t create the course. Try again.');
      elements['course-name'].focus();
    } finally {
      state.createPromise = null;
      setCreating(false);
    }
  });
}

async function requestClose() {
  if (elements['approval-dialog'].open) {
    if (pendingApprovals.resolving) return;
    elements['approval-dialog'].close();
  }
  if (state.transitioning) {
    if (!dirtyDialog.open) state.closePending = true;
    return;
  }
  await transition(async () => {
    try {
      await invoke('close_window');
    } catch {
      const message = 'Couldn’t close rede. Try closing it again.';
      if (createDialog.open) setCreateError(message);
      else if (state.location === 'chat') showCourseListStatus(message);
      else if (state.location === 'council') surfaceStatus('council', message, { error: true });
      else if (state.currentCourse && study.pane !== 'draft') surfaceStatus('study', message, { error: true });
      else if (state.currentCourse) setDraftStatus(message, 'error');
      else showCourseListStatus(message);
    }
  });
}

async function registerCloseConfirmation() {
  if (!window.__TAURI__?.event) return false;
  try {
    await window.__TAURI__.event.listen('tutorio:close-requested', () => void requestClose());
    await invoke('enable_close_confirmation');
    return true;
  } catch {
    return false;
  }
}

for (const element of document.querySelectorAll('[data-icon]')) setIcon(element, element.dataset.icon);

// The sidebar can be collapsed to an icon rail. The learner's choice is remembered; until they make one it starts
// collapsed in narrow windows, where the full sidebar would take a quarter of the width.
const SIDEBAR_KEY = 'tutorio.sidebar';
function setSidebarCollapsed(collapsed) {
  const shell = document.querySelector('.app-shell');
  if (!shell) return;
  shell.dataset.sidebar = collapsed ? 'collapsed' : 'expanded';
  const toggle = elements['sidebar-toggle'];
  const label = collapsed ? 'Expand sidebar' : 'Collapse sidebar';
  toggle.setAttribute('aria-expanded', String(!collapsed));
  toggle.setAttribute('aria-label', label);
  toggle.title = label;
}
function savedSidebarChoice() {
  try {
    return localStorage.getItem(SIDEBAR_KEY);
  } catch (error) {
    console.warn('Tutorio could not read the sidebar setting.', error);
    return null;
  }
}
const sidebarChoice = savedSidebarChoice();
setSidebarCollapsed(sidebarChoice === null ? window.matchMedia('(max-width: 899px)').matches : sidebarChoice === 'collapsed');
elements['sidebar-toggle'].addEventListener('click', () => {
  const collapsed = document.querySelector('.app-shell')?.dataset.sidebar !== 'collapsed';
  setSidebarCollapsed(collapsed);
  try {
    localStorage.setItem(SIDEBAR_KEY, collapsed ? 'collapsed' : 'expanded');
  } catch (error) {
    console.warn('Tutorio could not save the sidebar setting.', error);
  }
});

elements['today-date'].textContent = new Intl.DateTimeFormat(undefined, {
  weekday: 'long',
  month: 'long',
  day: 'numeric',
}).format(new Date());

elements['nav-today'].addEventListener('click', () => {
  if (state.location !== 'today') void transition(showToday);
});
elements['nav-chat'].addEventListener('click', () => {
  if (state.location !== 'chat' || state.currentCourse) void transition(showChat);
});
elements['nav-create'].addEventListener('click', openCreate);
elements['tab-chat'].addEventListener('click', () => {
  if (state.location !== 'chat') openConversation();
});
elements['hero-action'].addEventListener('click', () => {
  const recommendation = state.todayRecommendation;
  const course = recommendation?.course ?? state.courses[0];
  if (course) openCourse(course.id, Boolean(recommendation));
  else openCreate();
});
elements['retry-courses'].addEventListener('click', () => {
  elements['today-title'].focus();
  void loadCourses();
});
elements['retry-chat'].addEventListener('click', () => {
  elements['chat-title'].focus();
  void loadCourses().then(() => {
    if (state.location === 'chat' && state.coursesLoaded) mountChatPane();
  });
});
elements['retry-draft'].addEventListener('click', () => {
  if (state.currentCourse) {
    elements['course-title'].focus();
    void loadDraft(state.currentCourse.id);
  }
});
elements['save-draft'].addEventListener('click', () => void saveDraft());
draftInput.addEventListener('input', () => {
  if (!state.savePromise) {
    if (isDirty()) setDraftStatus('Unsaved changes', 'dirty');
    else if (state.updatedAt) showTimestamp('Draft saved');
    else setDraftStatus('No draft saved yet');
  }
  updateEditorControls();
});

document.addEventListener('keydown', (event) => {
  if (event.ctrlKey && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 's') {
    event.preventDefault();
    if (!createDialog.open && !dirtyDialog.open) {
      if (elements['pane-draft'].hidden) void saveCurrentAttempt();
      else void saveDraft();
    }
  }
});

elements['create-form'].addEventListener('submit', (event) => void createCourse(event));
elements['course-name'].addEventListener('input', () => setCreateError(''));
for (const id of ['close-create', 'cancel-create']) {
  elements[id].addEventListener('click', () => createDialog.close());
}
createDialog.addEventListener('cancel', (event) => {
  if (state.createPromise || state.transitioning) event.preventDefault();
});
// The parent alone subscribes to native close requests in the embedded workspace.
const closeConfirmationReady = embeddedCourse ? Promise.resolve(true) : registerCloseConfirmation();
// Dev Mode opens on Chat (D-44). Deferred scripts have all run by now, so the pane bundle and study.js are ready.
document.addEventListener('DOMContentLoaded', () => {
  if (embeddedCourse) {
    setupWorkbench();
    return;
  }
  showChat();
  void loadCourses().then(() => {
    if (location.hash) void openCourse(decodeURIComponent(location.hash.slice(1)));
  });
}, { once: true });

// Use the same unsaved draft and in-flight study checks as course changes.
document.querySelector('a[href="rede.html"]').addEventListener('click', event => {
  event.preventDefault();
  void transition(() => location.assign('rede.html'));
});

// Reuse the standalone navigation controls and the existing draft/assessment guards.
function setupWorkbench() {
  const toolbar = elements['course-nav'];
  const courses = elements['course-switch'];
  for (const name of ['today', 'chat', 'council']) toolbar.insertBefore(elements['nav-' + name], courses);
  elements['nav-chat'].querySelector('.nav-label').textContent = 'General chat';
  elements['nav-chat'].title = 'General chat';
  toolbar.append(elements['nav-create']);
  toolbar.hidden = false;
  courses.onchange = async () => {
    await openCourse(courses.value);
    courses.value = state.currentCourse?.id || '';
  };
  elements['course-exit'].onclick = () => void window.parent.redePrepareClose();
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !event.defaultPrevented && !document.querySelector('dialog[open]')) {
      event.preventDefault();
      void window.parent.redePrepareClose();
    }
  });
  window.redeCourseBridge = {
    async open(courseId, pane) {
      await loadCourses();
      if (!window.frameElement?.closest('dialog')?.open) return;
      const course = state.courses.find(item => item.id === courseId);
      if (pane === 'council') showCouncil();
      else if (pane === 'general' || (pane === 'chat' && !courseId)) showChat();
      else if (pane === 'today' || !course) showToday();
      else if (pane === 'chat') showCourse(course);
      else {
        setCurrentCourse(course);
        showWorkspace(coursePanes.includes(pane) ? pane : 'study');
      }
    },
    async leave() {
      if (document.querySelector('dialog[open]') || state.transitioning) return false;
      return transition(() => {
        setCurrentCourse(null);
        state.location = 'inactive';
        showOnly('inactive');
      });
    },
  };
}

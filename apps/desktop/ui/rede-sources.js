(() => {
  'use strict';
  const invoke = window.__TAURI__?.core?.invoke;
  const $ = (id) => document.getElementById(id);
  const esc = (value) =>
    String(value ?? '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;');
  const icon = (name) => `<svg class="ico" aria-hidden="true"><use href="rede-icons.svg#${name}"/></svg>`;
  const LIMIT_TITLE = 160;
  const LIMIT_TEXT = 400000;
  const kindLabels = { guide: 'Study guide', material: 'Material', past_paper: 'Past paper', note: 'Note' };
  const addKinds = ['material', 'past_paper', 'note'];

  const cache = new Map();
  const loaded = new Set();
  const loading = new Map();
  const addDrafts = new Map();
  let hooks = null;
  let bound = false;
  let panelOpen = false;
  let panelCourse = '';
  let panelLoading = false;
  let panelError = '';
  let editingId = '';
  let confirmId = '';
  let review = null;
  let missing = null;
  let retrievalVersion = 0;
  const reviewSending = new Set();

  const strip = () => $('source-strip');
  const panel = () => $('sources-panel');
  const reviewEl = () => $('source-review');

  function enabledCount(courseId) {
    return (cache.get(courseId) || []).filter((source) => source.enabled).length;
  }

  // A thread keeps an explicit choice. Until then Tutor defaults on when the course has enabled sources.
  function sourceOn(thread) {
    if (!thread?.course) return false;
    if (typeof thread.sourceChoice === 'boolean') return thread.sourceChoice;
    return thread.mode === 'Tutor' && enabledCount(thread.course) > 0;
  }

  function settingsKey(thread) {
    return [thread?.course, thread?.mode, thread?.agent, thread?.model, thread?.effort, thread?.sourceChoice, thread?.courseOnly].join('|');
  }

  function invalidatePreparation() {
    retrievalVersion += 1;
    cancelReview();
    clearMissing();
  }

  function loadSources(courseId, { force = false, report = false } = {}) {
    if (!invoke) return Promise.resolve([]);
    if (!force && loaded.has(courseId)) return Promise.resolve(cache.get(courseId) || []);
    if (!force && loading.has(courseId)) return loading.get(courseId);
    const request = Promise.resolve()
      .then(() => invoke('rede_sources', { courseId }))
      .then((list) => {
        const items = Array.isArray(list) ? list.filter((item) => item && typeof item === 'object') : [];
        cache.set(courseId, items);
        loaded.add(courseId);
        return items;
      })
      .finally(() => {
        if (loading.get(courseId) === request) loading.delete(courseId);
      });
    loading.set(courseId, request);
    return request;
  }

  function paintControl(thread) {
    const stripEl = strip();
    if (!stripEl) return;
    if (!invoke || !thread?.course) {
      stripEl.hidden = true;
      return;
    }
    stripEl.hidden = false;
    const on = sourceOn(thread);
    const toggle = $('source-toggle');
    toggle.setAttribute('aria-pressed', String(on));
    $('source-state').textContent = on ? 'On' : 'Off';
    $('source-only').hidden = !on;
    $('source-only-toggle').checked = !!thread.courseOnly;
    const list = cache.get(thread.course) || [];
    const manage = $('source-manage');
    manage.textContent = list.length ? `Sources (${list.length})` : 'Sources';
    manage.title = `${enabledCount(thread.course)} enabled`;
  }

  function sync(thread) {
    if (!hooks) return;
    if (review && review.threadId === thread?.id && review.settings !== settingsKey(thread)) invalidatePreparation();
    const stripEl = strip();
    if (!invoke || !thread?.course) {
      if (stripEl) stripEl.hidden = true;
      if (panelOpen) closePanel(false);
      cancelReview();
      clearMissing();
      return;
    }
    paintControl(thread);
    if (review && review.threadId === thread.id && review.agent !== thread.agent) {
      review.agent = thread.agent;
      renderReview();
    }
    if (!loaded.has(thread.course) && !loading.has(thread.course)) {
      const courseId = thread.course;
      loadSources(courseId).then(() => {
        if (!hooks) return;
        const currentThread = hooks.current();
        if (currentThread?.id === thread.id && currentThread.course === courseId) {
          paintControl(currentThread);
          if (panelOpen && panelCourse === courseId) renderList();
        }
      }).catch((error) => {
        if (panelOpen && panelCourse === courseId) setPanelError(String(error?.message || error));
      });
    }
  }

  function openThread(thread) {
    invalidatePreparation();
    cancelReview();
    clearMissing();
    if (panelOpen) closePanel(false);
    sync(thread);
  }

  function promptChanged(thread) {
    invalidatePreparation();
    if (review && review.threadId === thread?.id) cancelReview();
    if (missing && missing.threadId === thread?.id) clearMissing();
  }

  function placePanel() {
    const panelEl = panel();
    const manage = $('source-manage');
    if (!panelEl || panelEl.hidden || !manage) return;
    const rect = manage.getBoundingClientRect();
    const margin = 8;
    const width = Math.min(430, window.innerWidth - margin * 2);
    panelEl.style.width = width + 'px';
    const above = Math.max(120, rect.top - margin - 6);
    const below = Math.max(120, window.innerHeight - rect.bottom - margin - 6);
    const openUp = above >= 260 || above >= below;
    panelEl.style.maxHeight = Math.max(120, Math.min(openUp ? above : below, window.innerHeight - margin * 2)) + 'px';
    const height = Math.min(panelEl.offsetHeight, openUp ? above : below);
    const top = openUp ? Math.max(margin, rect.top - margin - height) : Math.min(window.innerHeight - margin - height, rect.bottom + margin);
    const left = Math.max(margin, Math.min(rect.left, window.innerWidth - width - margin));
    panelEl.style.top = Math.round(top) + 'px';
    panelEl.style.left = Math.round(left) + 'px';
  }

  function setPanelError(message) {
    panelError = message || '';
    const errorEl = panel()?.querySelector('.rd-panel-error');
    if (!errorEl) return;
    errorEl.textContent = panelError;
    errorEl.hidden = !panelError;
  }

  function setFormError(form, message) {
    const errorEl = form?.querySelector('.rd-form-error');
    if (!errorEl) return;
    errorEl.textContent = message || '';
    errorEl.hidden = !message;
  }

  function renderPanel() {
    const panelEl = panel();
    if (!panelEl) return;
    panelEl.innerHTML = `
      <div class="rd-panel-head">
        <strong>Course sources</strong>
        <button type="button" class="rd-icon" data-panel-close aria-label="Close course sources">${icon('x')}</button>
      </div>
      <p class="rd-panel-note">Text is stored on this computer. Chosen excerpts are sent to the selected agent’s provider when you chat.</p>
      <div class="rd-panel-error" role="alert" hidden></div>
      <div class="rd-list-wrap"></div>
      <form class="rd-add-form" novalidate>
        <h3>Add a source</h3>
        <label>Title<input name="title" maxlength="${LIMIT_TITLE}" required autocomplete="off"></label>
        <label>Kind<select name="kind"><option value="material">Material</option><option value="past_paper">Past paper</option><option value="note">Note</option></select></label>
        <label>Text<textarea name="text" rows="4" maxlength="${LIMIT_TEXT}" placeholder="Paste course text here"></textarea></label>
        <div class="rd-form-row">
          <button type="button" class="rd-file-btn" data-pick-file>${icon('paperclip')}Choose .txt or .md file</button>
          <input type="file" class="rd-file-input" accept=".txt,.md,text/plain,text/markdown" hidden aria-label="Choose a .txt or .md file">
          <button type="submit" class="rd-primary">Add source</button>
        </div>
        <p class="rd-form-error" role="alert" hidden></p>
      </form>`;
    const draft = addDrafts.get(panelCourse);
    if (draft) {
      const form = panelEl.querySelector('.rd-add-form');
      form.elements.title.value = draft.title;
      form.elements.kind.value = draft.kind;
      form.elements.text.value = draft.text;
    }
    setPanelError(panelError);
    renderList();
  }

  function sourceItemHtml(source) {
    const isGuide = source.kind === 'guide';
    const title = esc(source.title ?? '');
    const kind = kindLabels[source.kind] || source.kind || 'Source';
    const sections = Number(source.sections) || 0;
    const id = esc(source.id ?? '');
    const editForm =
      editingId === source.id
        ? `<form class="rd-edit-form" data-edit-form="${id}" novalidate>
            <label>Title<input name="title" maxlength="${LIMIT_TITLE}" required value="${title}"></label>
            <label>Replace text (optional)<textarea name="text" rows="3" maxlength="${LIMIT_TEXT}" placeholder="Leave empty to keep the current text"></textarea></label>
            <div class="rd-form-row">
              <button type="submit" class="rd-primary">Save</button>
              <button type="button" data-edit-cancel>Cancel</button>
            </div>
            <p class="rd-form-error" role="alert" hidden></p>
          </form>`
        : '';
    const confirm =
      confirmId === source.id
        ? `<div class="rd-confirm" role="group" aria-label="Confirm remove source">
            <p>Remove “${title}”? Its excerpts will no longer be used.</p>
            <div class="rd-confirm-actions">
              <button type="button" class="rd-danger" data-remove-confirm="${id}">Remove</button>
              <button type="button" data-remove-cancel="${id}">Cancel</button>
            </div>
          </div>`
        : '';
    return `<article class="rd-source" data-source="${id}">
      <div class="rd-source-top">
        <strong class="rd-source-title">${title}</strong>
        <span class="rd-kind">${esc(kind)}</span>
        <label class="rd-switch">
          <input type="checkbox" role="switch" data-source-toggle="${id}" aria-label="${esc('Use ' + (source.title || 'source'))}" ${source.enabled ? 'checked' : ''}>
          <span aria-hidden="true">${source.enabled ? 'On' : 'Off'}</span>
        </label>
      </div>
      <p class="rd-source-meta">${sections} ${sections === 1 ? 'section' : 'sections'}${isGuide ? ' · Synced from your saved study guide' : ''}</p>
      ${
        isGuide
          ? ''
          : `<div class="rd-source-actions">
              <button type="button" data-edit="${id}">Edit</button>
              <button type="button" data-remove="${id}">Remove</button>
            </div>`
      }
      ${confirm}
      ${editForm}
    </article>`;
  }

  function renderList() {
    const panelEl = panel();
    const wrap = panelEl?.querySelector('.rd-list-wrap');
    if (!wrap) return;
    const list = cache.get(panelCourse) || [];
    if (panelLoading && !loaded.has(panelCourse)) {
      wrap.innerHTML = '<p class="rd-empty">Loading sources…</p>';
      return;
    }
    if (!list.length) {
      wrap.innerHTML = '<p class="rd-empty">No sources yet. Add pasted text or a .txt or .md file below.</p>';
      return;
    }
    wrap.innerHTML = `<div class="rd-source-list">${list.map(sourceItemHtml).join('')}</div>`;
    if (panelOpen) placePanel();
  }

  function openPanel(courseId, { focusTitle = false } = {}) {
    if (!invoke || !courseId) return;
    panelOpen = true;
    panelCourse = courseId;
    editingId = '';
    confirmId = '';
    panelError = '';
    panelLoading = true;
    const panelEl = panel();
    panelEl.hidden = false;
    renderPanel();
    placePanel();
    if (focusTitle) panelEl.querySelector('.rd-add-form input[name=title]')?.focus();
    else panelEl.querySelector('[data-panel-close]')?.focus();
    loadSources(courseId, { force: true, report: true })
      .then(() => {
        if (!panelOpen || panelCourse !== courseId) return;
        panelLoading = false;
        setPanelError('');
        renderList();
        paintCurrent();
      })
      .catch((error) => {
        if (!panelOpen || panelCourse !== courseId) return;
        panelLoading = false;
        setPanelError(String(error?.message || error));
        renderList();
        paintCurrent();
      });
  }

  function closePanel(returnFocus = false) {
    panelOpen = false;
    panelCourse = '';
    panelLoading = false;
    editingId = '';
    confirmId = '';
    panelError = '';
    const panelEl = panel();
    if (panelEl) {
      panelEl.hidden = true;
      panelEl.innerHTML = '';
    }
    if (returnFocus) $('source-manage')?.focus();
  }

  function replaceSource(courseId, source) {
    if (!source?.id) return;
    invalidatePreparation();
    const list = cache.get(courseId) ? cache.get(courseId).slice() : [];
    const index = list.findIndex((item) => item.id === source.id);
    if (index >= 0) list[index] = source;
    else list.unshift(source);
    cache.set(courseId, list);
    loaded.add(courseId);
  }

  function validateSource(title, text) {
    if (!title) return 'Enter a title.';
    if (title.length > LIMIT_TITLE) return 'Keep the title under 160 characters.';
    if (!text.trim()) return 'Enter some text for this source.';
    if (text.length > LIMIT_TEXT) return 'Keep the text under 400,000 characters.';
    return '';
  }

  async function handleAdd(form) {
    if (form.dataset.busy) return;
    const title = form.elements.title.value.trim();
    const kind = form.elements.kind.value;
    const text = form.elements.text.value;
    if (!addKinds.includes(kind)) return setFormError(form, 'Choose a source kind.');
    const invalid = validateSource(title, text);
    if (invalid) return setFormError(form, invalid);
    const submit = form.querySelector('button[type=submit]');
    const courseId = panelCourse;
    invalidatePreparation();
    form.dataset.busy = '1';
    submit.disabled = true;
    setFormError(form, '');
    try {
      const source = await invoke('rede_source_add', { courseId, title, kind, text });
      if (source?.id) replaceSource(courseId, source);
      else await loadSources(courseId, { force: true, report: true });
      addDrafts.delete(courseId);
      if (panelOpen && panelCourse === courseId) {
        panel()?.querySelector('.rd-add-form')?.reset();
        editingId = '';
        confirmId = '';
        renderList();
        paintCurrent();
        form.elements.title.focus();
      }
    } catch (error) {
      if (panelOpen && panelCourse === courseId) setFormError(form, String(error?.message || error));
    } finally {
      delete form.dataset.busy;
      submit.disabled = false;
    }
  }

  async function handleEdit(form) {
    if (form.dataset.busy) return;
    const id = form.dataset.editForm;
    const courseId = panelCourse;
    const source = (cache.get(courseId) || []).find((item) => item.id === id);
    if (!source) return;
    if (source.kind === 'guide') return setFormError(form, 'Guides can only be switched on or off.');
    const title = form.elements.title.value.trim();
    const text = form.elements.text.value;
    if (!title) return setFormError(form, 'Enter a title.');
    if (title.length > LIMIT_TITLE) return setFormError(form, 'Keep the title under 160 characters.');
    if (text.length > LIMIT_TEXT) return setFormError(form, 'Keep the text under 400,000 characters.');
    const args = { courseId, sourceId: id, title };
    if (text.trim()) args.text = text;
    const submit = form.querySelector('button[type=submit]');
    invalidatePreparation();
    form.dataset.busy = '1';
    submit.disabled = true;
    setFormError(form, '');
    try {
      const updated = await invoke('rede_source_update', args);
      if (updated?.id) replaceSource(courseId, updated);
      else if (text.trim()) source.revision = (Number(source.revision) || 0) + 1;
      if (panelOpen && panelCourse === courseId) {
        editingId = '';
        renderList();
        paintCurrent();
      }
    } catch (error) {
      if (panelOpen && panelCourse === courseId) setFormError(form, String(error?.message || error));
    } finally {
      delete form.dataset.busy;
      submit.disabled = false;
    }
  }

  async function handleToggle(input) {
    if (input.dataset.saving) {
      input.checked = !input.checked;
      return;
    }
    const id = input.dataset.sourceToggle;
    const courseId = panelCourse;
    const list = cache.get(courseId) || [];
    const source = list.find((item) => item.id === id);
    if (!source) return;
    const wanted = input.checked;
    invalidatePreparation();
    const article = input.closest('.rd-source');
    const stateText = article?.querySelector('.rd-switch span');
    setPanelError('');
    input.dataset.saving = '1';
    try {
      const updated = await invoke('rede_source_update', {
        courseId,
        sourceId: id,
        enabled: wanted,
      });
      if (updated?.id) replaceSource(courseId, updated);
      else source.enabled = wanted;
      const current = (cache.get(courseId) || []).find((item) => item.id === id) || source;
      if (panelOpen && panelCourse === courseId && article?.isConnected) {
        input.checked = !!current.enabled;
        if (stateText) stateText.textContent = current.enabled ? 'On' : 'Off';
      }
      if (panelOpen && panelCourse === courseId) paintCurrent();
    } catch (error) {
      if (panelOpen && panelCourse === courseId && input.isConnected) {
        input.checked = !!source.enabled;
        if (stateText) stateText.textContent = source.enabled ? 'On' : 'Off';
        setPanelError(String(error?.message || error));
      }
    } finally {
      delete input.dataset.saving;
    }
  }

  function handleFile(input) {
    const file = input.files?.[0];
    if (!file) return;
    const form = input.closest('.rd-add-form');
    input.value = '';
    if (!/\.(txt|md)$/i.test(file.name)) {
      setFormError(form, 'Choose a .txt or .md file.');
      return;
    }
    file
      .text()
      .then((text) => {
        if (!form || !form.isConnected) return;
        if (text.length > LIMIT_TEXT) {
          setFormError(form, 'Keep the text under 400,000 characters.');
          return;
        }
        form.elements.text.value = text;
        if (!form.elements.title.value.trim()) {
          form.elements.title.value = file.name.replace(/\.(txt|md)$/i, '').slice(0, LIMIT_TITLE);
        }
        rememberAddDraft(form);
        setFormError(form, '');
      })
      .catch((error) => setFormError(form, String(error?.message || error)));
  }

  async function removeSource(id) {
    const courseId = panelCourse;
    setPanelError('');
    invalidatePreparation();
    try {
      await invoke('rede_source_remove', { courseId, sourceId: id });
      invalidatePreparation();
      cache.set(
        courseId,
        (cache.get(courseId) || []).filter((item) => item.id !== id),
      );
      if (panelOpen && panelCourse === courseId) {
        confirmId = '';
        renderList();
        paintCurrent();
      }
    } catch (error) {
      if (panelOpen && panelCourse === courseId) {
        confirmId = '';
        renderList();
        setPanelError(String(error?.message || error));
      }
    }
  }

  function paintCurrent() {
    const thread = hooks?.current();
    if (thread) paintControl(thread);
  }

  function cancelReview() {
    review = null;
    if (!missing) {
      const el = reviewEl();
      if (el) {
        el.hidden = true;
        el.innerHTML = '';
      }
    }
  }

  function clearMissing() {
    missing = null;
    if (!review) {
      const el = reviewEl();
      if (el) {
        el.hidden = true;
        el.innerHTML = '';
      }
    }
  }

  function reviewLabel() {
    const all = review.passages.length;
    const count = review.selected.size;
    const noun = all === 1 ? 'excerpt' : 'excerpts';
    if (count === all) return `${all} ${noun} for ${review.agent}`;
    return `${count} of ${all} ${noun} for ${review.agent}`;
  }

  function updateReviewState() {
    if (!review) return;
    const el = reviewEl();
    const label = el?.querySelector('#rd-review-toggle span');
    if (label) label.textContent = reviewLabel();
    const send = el?.querySelector('#rd-review-send');
    if (send) send.disabled = review.selected.size === 0;
    const hint = el?.querySelector('.rd-review-hint');
    if (hint) hint.hidden = review.selected.size > 0;
  }

  function renderReview() {
    if (!review) return cancelReview();
    const el = reviewEl();
    if (!el) return;
    missing = null;
    const passages = review.passages;
    const list = passages
      .map(
        (passage, index) => `<li><label>
          <input type="checkbox" data-passage="${index}" ${review.selected.has(index) ? 'checked' : ''}>
          <span><strong>${esc(passage.title ?? '')}</strong>${passage.section ? ` · ${esc(passage.section)}` : ''}
          <span class="rd-snippet">${esc(passage.text ?? '')}</span></span>
        </label></li>`,
      )
      .join('');
    el.hidden = false;
    el.innerHTML = `<section class="rd-review" role="group" aria-label="Course excerpts before sending">
      <div class="rd-review-line">
        <button type="button" class="rd-review-toggle" id="rd-review-toggle" aria-expanded="${review.expanded}" aria-controls="rd-review-body">
          <span>${esc(reviewLabel())}</span>${icon('chevron-down')}
        </button>
        <button type="button" class="rd-review-primary" id="rd-review-send" ${review.selected.size === 0 ? 'disabled' : ''}>Send</button>
        <button type="button" class="rd-review-cancel" id="rd-review-cancel">Cancel</button>
      </div>
      <div class="rd-review-body" id="rd-review-body" ${review.expanded ? '' : 'hidden'}>
        <p>These excerpts will be sent to ${esc(review.agent)}. Uncheck any you want to leave out.</p>
        <ul>${list}</ul>
        <p class="rd-review-hint" ${review.selected.size === 0 ? '' : 'hidden'}>Choose at least one excerpt to send.</p>
      </div>
    </section>`;
  }

  function showReview(thread, prompt, passages, action = 'send') {
    missing = null;
    review = {
      threadId: thread.id,
      settings: settingsKey(thread),
      prompt,
      action,
      agent: thread.agent,
      passages,
      selected: new Set(passages.map((_, index) => index)),
      expanded: false,
    };
    renderReview();
  }

  function renderMissing() {
    if (!missing) return clearMissing();
    const el = reviewEl();
    if (!el) return;
    review = null;
    el.hidden = false;
    el.innerHTML = `<div class="rd-missing" role="status">
      <p>Nothing was found in your course sources for this question.</p>
      <div class="rd-missing-actions">
        <button type="button" data-missing-action="add">Add material</button>
        <button type="button" class="rd-primary" data-missing-action="general">Ask for a general answer</button>
      </div>
    </div>`;
  }

  function showMissing(thread, prompt, action = 'send') {
    review = null;
    missing = { threadId: thread.id, prompt, action };
    renderMissing();
  }

  async function confirmReview() {
    if (!review) return;
    const currentReview = review;
    const thread = hooks.current();
    if (!thread || thread.id !== currentReview.threadId || currentReview.settings !== settingsKey(thread)) {
      cancelReview();
      return;
    }
    if (!currentReview.selected.size) return;
    const chosen = [...currentReview.selected].sort((a, b) => a - b).map((index) => currentReview.passages[index]);
    const cited = {
      courseId: thread.course,
      passages: chosen.map(({ sourceId, revision, position }) => ({ sourceId, revision, position })),
      courseOnly: !!thread.courseOnly,
    };
    const prompt = currentReview.prompt;
    if (reviewSending.has(thread.id)) return;
    reviewSending.add(thread.id);
    cancelReview();
    try { await hooks.deliver(thread, prompt, currentReview.action, { cited }); }
    finally { reviewSending.delete(thread.id); }
  }

  async function deliverError(thread, prompt, error, action = 'send') {
    if (hooks.retryError?.(thread, prompt, error, action)) return;
    if (thread.title === 'New chat') thread.title = prompt.slice(0, 42);
    thread.messages.push({ role: 'user', text: prompt, ...(action !== 'send' && { depthAction: action }) });
    thread.messages.push({
      agent: thread.agent,
      role: 'assistant',
      mode: thread.mode,
      error: true,
      text: String(error?.message || error),
      date: Date.now(),
    });
    thread.draft = prompt;
    hooks.save();
    if (hooks.current() === thread) hooks.refresh();
  }

  async function begin(thread, prompt, action = 'send') {
    if (!invoke || !thread?.course) return false;
    if (reviewSending.has(thread.id)) return true;
    if (thread.sourceChoice === false) return false;
    if (thread.sourceChoice !== true && thread.mode !== 'Tutor') return false;
    if (review && review.threadId === thread.id && review.prompt === prompt) {
      confirmReview();
      return true;
    }
    const ticket = ++retrievalVersion;
    const snapshot = settingsKey(thread);
    const oldDepthPrompts = new Set([
      'Go one level deeper.', 'Explain that more simply.', 'Show me a worked example.',
      'Take the suggested detour.', 'Back to the lesson.',
    ]);
    const previousQuestion = [...(thread.messages || [])].reverse().find((message) =>
      message?.role === 'user' && !message.depthAction && !oldDepthPrompts.has(message.text),
    );
    const query = action === 'send' ? prompt : previousQuestion?.text;
    if (!query) return false;
    try {
      await loadSources(thread.course, { report: true });
    } catch (error) {
      if (ticket === retrievalVersion && hooks.current() === thread) await deliverError(thread, prompt, error, action);
      return true;
    }
    if (ticket !== retrievalVersion || hooks.current() !== thread || snapshot !== settingsKey(thread)) return true;
    if (!sourceOn(thread)) return false;
    cancelReview();
    clearMissing();
    let result;
    try {
      result = await invoke('rede_retrieve', { courseId: thread.course, query });
    } catch (error) {
      if (ticket === retrievalVersion && hooks.current() === thread) await deliverError(thread, prompt, error, action);
      return true;
    }
    const now = settingsKey(thread);
    if (ticket !== retrievalVersion || hooks.current() !== thread || snapshot !== now || !sourceOn(thread)) return true;
    const passages = Array.isArray(result?.passages) ? result.passages.slice(0, 6).filter((item) => item && typeof item === 'object') : [];
    const isMissing = !!result?.missing || !passages.length;
    if (isMissing && thread.courseOnly) {
      showMissing(thread, prompt, action);
      return true;
    }
    if (isMissing) {
      await hooks.deliver(thread, prompt, action, { general: true });
      return true;
    }
    showReview(thread, prompt, passages, action);
    return true;
  }

  function citedChat({ requestId, agent, model, effort, prompt, history, courseId, passages, courseOnly, threadId, includeProposals }) {
    if (!invoke) throw Error('Open the desktop app to use your local agents.');
    const providers = window.redeAgents || {};
    const provider = providers[agent];
    if (!provider?.models?.includes(model) || !provider.efforts.includes(effort)) {
      throw Error('Check the selected agent, model and effort.');
    }
    return invoke('rede_cited_chat', {
      requestId,
      threadId, includeProposals,
      agent: provider.id,
      model: model === 'Auto' ? null : provider.id === 'claude' ? model.toLowerCase() : model,
      effort: effort.toLowerCase(),
      prompt,
      history: history.slice(-32).map(({ role, text }) => ({
        role: ['user', 'learner'].includes(role) ? 'user' : 'assistant',
        text,
      })),
      courseId,
      passages: passages.map(({ sourceId, revision, position }) => ({ sourceId, revision, position })),
      courseOnly: !!courseOnly,
    });
  }

  function renderReply(message, index) {
    if (!message || typeof message.text !== 'string') return '';
    const root = document.createElement('div');
    root.innerHTML = window.redeProse(message.text);
    const citations = Array.isArray(message.citations) ? message.citations.filter((item) => item && typeof item.label === 'string') : [];
    if (citations.length) {
      const byLabel = new Map(citations.map((item) => [item.label, item]));
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      const textNodes = [];
      while (walker.nextNode()) textNodes.push(walker.currentNode);
      for (const node of textNodes) {
        if (node.parentElement?.closest('code, pre, a, script, style, [data-math], .math, .katex, .MathJax')) continue;
        const pattern = /\[((?:S\d+)(?:\s*,\s*S\d+)*)\]/g;
        const original = node.nodeValue || '';
        let match; let last = 0;
        const fragment = document.createDocumentFragment();
        while ((match = pattern.exec(original))) {
          const labels = match[1].split(/\s*,\s*/).filter((label) => byLabel.has(label));
          if (!labels.length) continue;
          fragment.append(document.createTextNode(original.slice(last, match.index)));
          for (const [labelIndex, label] of labels.entries()) {
            if (labelIndex) fragment.append(document.createTextNode(', '));
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'rd-cite';
            button.dataset.cite = label;
            button.dataset.message = String(index);
            button.setAttribute('aria-expanded', 'false');
            button.setAttribute('aria-label', `Open source ${label}`);
            button.textContent = `[${label}]`;
            fragment.append(button);
          }
          last = pattern.lastIndex;
        }
        if (last) {
          fragment.append(document.createTextNode(original.slice(last)));
          node.replaceWith(fragment);
        }
      }
    }
    const general = message.general
      ? '<div class="rd-general">General answer, not from your course sources</div>'
      : '';
    const unverified =
      Number(message.removed) > 0
        ? '<p class="rd-unverified" role="status">Some citations could not be verified.</p>'
        : '';
    const panel = citations.length
      ? `<div class="rd-cite-panel" data-cite-panel="${index}" role="region" aria-label="Cited passage" hidden></div>`
      : '';
    return general + root.innerHTML + unverified + panel;
  }

  async function openCitation(button) {
    const index = Number(button.dataset.message);
    const label = button.dataset.cite;
    const thread = hooks?.current();
    const message = thread?.messages?.[index];
    const citation = (message?.citations || []).find((item) => item.label === label);
    const answer = button.closest('.answer');
    const panelEl = answer?.querySelector('[data-cite-panel]');
    if (!citation || !panelEl) return;
    const wasOpen = panelEl.dataset.label === label && !panelEl.hidden;
    for (const citeButton of answer.querySelectorAll('.rd-cite')) {
      citeButton.setAttribute('aria-expanded', String(citeButton === button && !wasOpen));
    }
    if (wasOpen) {
      panelEl.hidden = true;
      panelEl.dataset.label = '';
      panelEl.innerHTML = '';
      return;
    }
    panelEl.dataset.label = label;
    panelEl.hidden = false;
    panelEl.innerHTML = '<p class="rd-cite-text">Opening passage…</p>';
    try {
      const result = await invoke('rede_citation_open', {
        courseId: message.courseId || thread.course,
        sourceId: citation.sourceId,
        revision: citation.revision,
        position: citation.position,
      });
      if (!panelEl.isConnected || panelEl.dataset.label !== label) return;
      const title = result?.title ?? citation.title ?? '';
      const section = result?.section ?? citation.section ?? '';
      const meta = [title, section].filter(Boolean).map(esc).join(' · ');
      let inner = '';
      if (result?.status === 'removed') {
        inner = '<p class="rd-cite-status">This source was removed since this answer.</p>';
        if (meta) inner += `<p class="rd-cite-meta">${meta}</p>`;
      } else {
        if (result?.status === 'changed') {
          inner += '<p class="rd-cite-status">This source changed since this answer. Here is the original passage.</p>';
        }
        if (meta) inner += `<p class="rd-cite-meta">${meta}</p>`;
        inner += `<p class="rd-cite-text">${esc(result?.text ?? '')}</p>`;
      }
      panelEl.innerHTML = inner;
      panelEl.scrollIntoView({ block: 'nearest' });
    } catch (error) {
      if (!panelEl.isConnected || panelEl.dataset.label !== label) return;
      panelEl.innerHTML = `<p class="rd-cite-status">${esc(String(error?.message || error))}</p>`;
    }
  }

  function bind() {
    if (bound) return;
    bound = true;
    $('source-toggle')?.addEventListener('click', () => {
      const thread = hooks?.current();
      if (!thread?.course) return;
      thread.sourceChoice = !sourceOn(thread);
      hooks.save();
      invalidatePreparation();
      paintControl(thread);
    });
    $('source-only-toggle')?.addEventListener('change', (event) => {
      const thread = hooks?.current();
      if (!thread?.course) return;
      thread.courseOnly = event.target.checked;
      hooks.save();
      invalidatePreparation();
    });
    $('source-manage')?.addEventListener('click', () => {
      const thread = hooks?.current();
      if (!thread?.course) return;
      if (panelOpen && panelCourse === thread.course) closePanel(true);
      else openPanel(thread.course);
    });
    const panelEl = panel();
    panelEl?.addEventListener('click', (event) => {
      const button = event.target.closest('button');
      if (!button) return;
      if (button.hasAttribute('data-panel-close')) return closePanel(true);
      if (button.hasAttribute('data-pick-file')) {
        panelEl.querySelector('.rd-file-input')?.click();
        return;
      }
      if (button.dataset.edit) {
        editingId = button.dataset.edit;
        confirmId = '';
        renderList();
        panelEl.querySelector('.rd-edit-form input[name=title]')?.focus();
        return;
      }
      if (button.hasAttribute('data-edit-cancel')) {
        editingId = '';
        renderList();
        return;
      }
      if (button.dataset.remove) {
        confirmId = button.dataset.remove;
        editingId = '';
        renderList();
        panelEl.querySelector('[data-remove-confirm]')?.focus();
        return;
      }
      if (button.hasAttribute('data-remove-cancel')) {
        confirmId = '';
        renderList();
        return;
      }
      if (button.dataset.removeConfirm) {
        removeSource(button.dataset.removeConfirm);
      }
    });
    panelEl?.addEventListener('change', (event) => {
      const target = event.target;
      if (target.matches?.('[data-source-toggle]')) handleToggle(target);
      else if (target.matches?.('.rd-file-input')) handleFile(target);
      else if (target.closest?.('.rd-add-form')) rememberAddDraft(target.closest('.rd-add-form'));
    });
    panelEl?.addEventListener('input', (event) => {
      const form = event.target.closest?.('.rd-add-form');
      if (form) rememberAddDraft(form);
    });
    panelEl?.addEventListener('submit', (event) => {
      event.preventDefault();
      const form = event.target;
      if (form.matches('.rd-add-form')) handleAdd(form);
      else if (form.matches('.rd-edit-form')) handleEdit(form);
    });
    reviewEl()?.addEventListener('click', async (event) => {
      const button = event.target.closest('button');
      if (!button) return;
      if (button.id === 'rd-review-toggle' && review) {
        review.expanded = !review.expanded;
        const body = $('rd-review-body');
        if (body) body.hidden = !review.expanded;
        button.setAttribute('aria-expanded', String(review.expanded));
        return;
      }
      if (button.id === 'rd-review-send') return confirmReview();
      if (button.id === 'rd-review-cancel') return cancelReview();
      if (button.dataset.missingAction === 'add') {
        const thread = hooks.current();
        if (!thread?.course) return;
        clearMissing();
        openPanel(thread.course, { focusTitle: true });
        return;
      }
      if (button.dataset.missingAction === 'general') {
        if (!missing) return;
        const info = missing;
        clearMissing();
        const thread = hooks.current();
        if (thread?.id === info.threadId) await hooks.deliver(thread, info.prompt, info.action, { general: true });
      }
    });
    reviewEl()?.addEventListener('change', (event) => {
      const input = event.target;
      if (!input.matches?.('[data-passage]') || !review) return;
      const index = Number(input.dataset.passage);
      if (input.checked) review.selected.add(index);
      else review.selected.delete(index);
      updateReviewState();
    });
    document.addEventListener('pointerdown', (event) => {
      if (!panelOpen) return;
      const panelEl = panel();
      if (panelEl?.contains(event.target) || event.target.closest?.('#source-manage')) return;
      closePanel(false);
    });
    document.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || !panelOpen) return;
      event.preventDefault();
      closePanel(true);
    });
    window.addEventListener('resize', () => {
      if (panelOpen) placePanel();
    });
    document.getElementById('messages')?.addEventListener('click', (event) => {
      const button = event.target.closest?.('.rd-cite');
      if (button) openCitation(button);
    });
  }

  function rememberAddDraft(form) {
    if (!form || !panelCourse) return;
    addDrafts.set(panelCourse, {
      title: form.elements.title.value,
      kind: form.elements.kind.value,
      text: form.elements.text.value,
    });
  }

  window.redeSources = {
    attach(nextHooks) {
      hooks = nextHooks;
      bind();
    },
    begin,
    citedChat,
    openThread,
    promptChanged,
    renderReply,
    sync,
    sourceOn,
  };
})();

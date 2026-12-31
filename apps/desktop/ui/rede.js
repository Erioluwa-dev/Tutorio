(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const invoke = window.__TAURI__?.core?.invoke;
  const demo = !invoke;
  const agents = window.redeAgents;
  const kinds = ['Notes', 'Cards', 'Quiz', 'Exam'];
  const icons = ['book-open', 'layers', 'circle-check', 'timer'];
  const escape = (s) =>
    String(s).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
  const icon = (name) => `<svg class="ico" aria-hidden="true"><use href="rede-icons.svg#${name}"/></svg>`;
  const leaf = '<span class="leaf"></span>';
  const options = (values, current) =>
    values.map((v) => `<option ${v === current ? 'selected' : ''}>${escape(v)}</option>`).join('');
  for (const el of document.querySelectorAll('[data-icon]'))
    el.insertAdjacentHTML('afterbegin', icon(el.dataset.icon));
  const shell = $('shell'),
    modal = $('modal'),
    content = modal.querySelector('section'),
    question = $('question');
  const initial = { courses: [], threads: [], current: null, roles: ['Claude Code', 'Same as lead'], timings: {} };
  function thread(id, title, course = '', messages = []) {
    return {
      id,
      title,
      course,
      messages,
      draft: '',
      mode: 'Chat',
      depthMode: 'auto',
      agent: state?.roles[0] || 'Claude Code',
      model: 'Auto',
      effort: 'Auto',
    };
  }
  let state = initial;
  if (demo) {
    state.courses = [
      { id: 'cs', title: 'Data Structures' },
      { id: 'ma', title: 'Calculus II' },
      { id: 'os', title: 'Operating Systems' },
    ];
    state.threads = [
      thread('trees', 'Binary search trees', 'cs', [
        { role: 'user', text: 'How does a binary search tree work? Walk me through a search with an example.' },
        {
          role: 'assistant',
          agent: 'Claude Code',
          example: true,
          text: 'Compare the target with the current node. Go left for smaller values and right for larger values. To find 6, visit 8, 3, then 6.',
        },
      ]),
      thread('linked', 'Linked lists', 'cs', [
        { role: 'user', text: 'How does a linked list store data?' },
        {
          role: 'assistant',
          agent: 'Codex',
          text: 'Each node stores a value and a reference to the next node. To insert after a node you already have, update two references. How would you insert at the head?',
        },
      ]),
      thread('stack', 'Stacks and queues', 'cs'),
      thread('series', 'Infinite series', 'ma'),
      thread('parts', 'Integration by parts', 'ma'),
      thread('process', 'Process scheduling', 'os'),
    ];
    state.current = 'trees';
    Object.assign(state.threads[0], { model: 'Sonnet', effort: 'High' });
  }
  const current = () => state.threads.find((t) => t.id === state.current);
  const course = (t) => state.courses.find((c) => c.id === t.course);
  const jobs = [],
    collapsed = new Set();
  let tab = 'Notes',
    panel = false;
  const narrow = () => innerWidth <= 760;
  window
    .matchMedia('(max-width: 1020px)')
    .addEventListener('change', (e) => shell.classList.toggle('collapsed', e.matches));
  if (!navigator.platform.includes('Mac')) {
    for (const key of document.querySelectorAll('kbd')) key.textContent = key.textContent.replace('⌘ ', 'Ctrl ');
  }
  function chatHistory(messages) {
    return messages.filter((message, index) => !message.error &&
      !(message.role === 'user' && (messages[index + 1]?.role === 'assistant' && messages[index + 1]?.error)));
  }
  function pruneJobs(jobs) {
    const finished = jobs.filter((job) => job.end).sort((a, b) => b.end - a.end);
    const keep = new Set(finished.slice(0, 50));
    for (let i = jobs.length - 1; i >= 0; i--) {
      if (jobs[i].end && !keep.has(jobs[i])) jobs.splice(i, 1);
    }
  }
  function save() {
    pruneJobs(jobs);
    try {
      state.layout = { tab, panel, collapsed: [...collapsed], width: shell.style.getPropertyValue('--width') };
      window.redeStorage.setRoot(state);
    } catch {
      $('foot').textContent = 'Local storage full. New changes could not be saved.';
    }
  }
  function setDraft(t, text) {
    t.draft = text;
    window.redeStorage.setDraft(t.id, text);
  }
  function takeRetryPair(t, retry) {
    if (!retry || !t.messages.includes(retry.failed) || !t.messages.includes(retry.user)) return false;
    t.messages.splice(t.messages.indexOf(retry.failed), 1);
    t.messages.splice(t.messages.indexOf(retry.user), 1);
    return true;
  }
  function popup(title, body) {
    modal.querySelector('strong').textContent = title;
    content.innerHTML = body;
    if (!modal.open) modal.showModal();
  }
  window.addEventListener('rede-finish-draft', () =>
    popup('Finish your draft', 'Save or cancel your open draft first.'),
  );
  modal.querySelector('button').onclick = () => modal.close();
  function showError(e) {
    popup('Could not complete action', escape(e.message || e));
  }
  function link(t) {
    return `<button data-thread="${escape(t.id)}" class="thread ${t === current() ? 'active' : ''}"><span>${escape(t.title)}</span><i aria-label="Responding" hidden>•</i></button>`;
  }
  function tree() {
    const pinned = state.threads.filter((t) => !t.archived && t.pinned);
    const loose = state.threads.filter((t) => !t.archived && !course(t) && (!t.document || t.messages.length));
    $('tree').innerHTML =
      (pinned.length ? '<div class="label">Pinned</div>' + pinned.map(link).join('') : '') +
      `<div class="label">Courses<button class="end" title="New course" id="create">${icon('plus')}</button></div>` +
      state.courses
        .map(
          (c) =>
            `<div class="group"><button data-folder="${escape(c.id)}">${icon(collapsed.has(c.id) ? 'folder' : 'folder-open')}<span>${escape(c.title)}</span></button><button data-new="${escape(c.id)}" title="New course chat">${icon('plus')}</button></div>${
              collapsed.has(c.id)
                ? ''
                : (demo
                    ? ''
                    : `<button class="thread course-hub" data-hub="${escape(c.id)}">Study &amp; assessments</button>`) +
                  state.threads
                    .filter((t) => !t.archived && t.course === c.id)
                    .map(link)
                    .join('')
            }`,
        )
        .join('') +
      (loose.length ? '<div class="label">Chats</div>' + loose.map(link).join('') : '');
    $('create').onclick = createCourse;
    updateActivity();
  }
  function updateActivity() {
    const running = jobs.filter((job) => !job.end);
    const threads = new Set(running.map((job) => job.threadId));
    for (const link of $('tree').querySelectorAll('[data-thread]'))
      link.querySelector('i').hidden = !threads.has(link.dataset.thread);
    $('running').textContent = running.length || '';
  }
  $('tree').onclick = (e) => {
    const data = e.target.closest('button')?.dataset;
    if (!data) return;
    if (data.hub) window.redeCourseOpen(data.hub);
    if (data.thread) open(data.thread);
    if (data.new) create(data.new);
    if (data.folder) {
      if (!collapsed.delete(data.folder)) collapsed.add(data.folder);
      tree();
    }
  };
  function create(id = '') {
    const t = thread(crypto.randomUUID(), 'New chat', id);
    state.threads.unshift(t);
    collapsed.delete(id);
    open(t.id, false);
    question.focus();
  }
  function createCourse() {
    popup(
      'New course',
      '<form><input placeholder="Course title" maxlength="100" required><button class="primary">Create course</button></form>',
    );
    content.querySelector('input').focus();
    content.querySelector('form').onsubmit = async (e) => {
      e.preventDefault();
      const title = e.target.elements[0].value.trim();
      if (!title) return;
      e.target.querySelector('button').disabled = true;
      try {
        const c = demo ? { id: crypto.randomUUID(), title } : await invoke('create_course', { title });
        state.courses.unshift({ id: c.id, title: c.title });
        create(c.id);
      } catch (err) {
        showError(err);
      }
    };
  }
  $('crumb').onclick = () => {
    const t = current();
    popup(
      'Conversation',
      `<form><label>Title<input required maxlength="120" value="${escape(t.title)}"></label><label>Course<select><option value="">Standalone</option>${state.courses.map((c) => `<option value="${escape(c.id)}" ${c.id === t.course ? 'selected' : ''}>${escape(c.title)}</option>`).join('')}</select></label><button class="primary">Save changes</button></form><button id="archive">${t.archived ? 'Restore' : 'Archive'} conversation</button>`,
    );
    $('archive').onclick = () => {
      t.archived = !t.archived;
      const next = state.threads.find((item) => !item.archived);
      if (!t.archived) open(t.id);
      else if (next) open(next.id, false);
      else create();
    };
    content.querySelector('form').onsubmit = (e) => {
      e.preventDefault();
      t.title = e.target.elements[0].value.trim() || t.title;
      const previousCourse = t.course;
      t.course = e.target.elements[1].value;
      if (t.course !== previousCourse && current() === t) window.redeSources?.openThread(t);
      collapsed.delete(t.course);
      modal.close();
      heading();
      tree();
      save();
    };
  };
  window.addEventListener('rede-note-title', (e) => {
    const t = state.threads.find((t) => t.id === e.detail.id);
    if (!t?.document) return;
    t.title = e.detail.title;
    save();
    tree();
    heading();
  });
  function heading() {
    const t = current();
    $('crumb').innerHTML =
      (course(t) ? `<span>${escape(course(t).title)}</span>${icon('chevron-right')}` : '') +
      `<span>${escape(t.title)}</span>`;
    $('star').classList.toggle('active', !!t.pinned);
    $('classic').hidden = demo;
    $('classic').onclick = () => window.redeCourseOpen(course(t)?.id || '', 'today');
  }
  $('star').onclick = () => {
    current().pinned = !current().pinned;
    heading();
    tree();
    save();
  };
  // Roles change the conversation, never the Council's authoring and checking configuration.
  const modes = {
    Chat: { icon: 'message-square', prompt: '' },
    Tutor: {
      icon: 'graduation-cap',
      prompt: 'Tutor the learner at the requested depth.',
    },
    Examiner: {
      icon: 'circle-check',
      prompt:
        'Act as a practice examiner. Ask one question at a time, wait for the attempt before revealing the answer, then give feedback.',
    },
    Reviewer: {
      icon: 'pen-line',
      prompt:
        'Review the learner’s work. Identify a strength, correct mistakes with reasons and propose one specific improvement.',
    },
  };
  const trigger = $('agent-trigger');
  const picker = $('agent-picker');
  const role = $('chat-role');
  const logo = (name) =>
    !Object.hasOwn(agents, name)
      ? icon('sparkles')
      : `<svg class="provider-logo" aria-hidden="true"><use href="rede-logos.svg#${agents[name].id}"/></svg>`;
  role.innerHTML = options(Object.keys(modes), 'Chat');
  role.onchange = () => {
    current().mode = role.value;
    $('role-icon').innerHTML = icon(modes[role.value].icon);
    depthControls(current());
    window.redeSources?.sync(current());
    messages();
    save();
  };
  // Depth is a per-thread teaching preference. It does not change model effort or Council roles.
  const depthMode = $('depth-mode');
  const depthPrompts = {
    deeper: 'Go one level deeper.',
    simplify: 'Explain that more simply.',
    example: 'Show me a worked example.',
    accept: 'Take the suggested detour.',
    return: 'Back to the lesson.',
  };
  function depthControls(t) {
    depthMode.hidden = t.mode !== 'Tutor';
    depthMode.value = /^[1-5]$/.test(t.depthMode) ? t.depthMode : 'auto';
    for (const option of depthMode.options) {
      if (option.value === 'auto') continue;
      option.textContent = option.selected ? 'Level ' + option.value : option.value + ' · ' + option.dataset.label;
    }
    depthMode.title =
      depthMode.value === 'auto'
        ? 'Let the tutor adapt the depth of each explanation'
        : 'Level ' + depthMode.value + ' · ' + depthMode.selectedOptions[0].dataset.label;
  }
  depthMode.onchange = () => {
    const t = current();
    t.depthMode = depthMode.value;
    depthControls(t);
    save();
  };
  function depthSummary(plan) {
    if (!plan) return '';
    return `<div class="depth-info"><strong>Level ${escape(plan.level)} · ${escape(plan.label)}</strong><span>${escape(plan.why)}</span></div>`;
  }
  function depthActions(plan) {
    const action = (name, label) => `<button data-depth="${name}">${label}</button>`;
    const adjust = [
      plan.level < 5 && !plan.offer ? action('deeper', 'Go deeper') : '',
      plan.level > 1 ? action('simplify', 'Simplify') : '',
      action('example', 'Example'),
      plan.detour ? action('return', 'Back to lesson') : '',
    ].join('');
    const offer =
      plan.offer && !plan.detour
        ? `<div class="depth-offer"><span>Explore level ${Number(plan.level) + 1}?</span>${action('accept', 'Take detour')}${action('stay', 'Stay here')}</div>`
        : '';
    return `<div class="depth-actions">${adjust}</div>${offer}`;
  }
  function sizeQuestion() {
    if (!question.value) {
      question.style.removeProperty('height');
      return;
    }
    question.style.height = '0px';
    question.style.height = Math.min(140, question.scrollHeight + 1) + 'px';
  }
  let composerWidth = 0;
  new ResizeObserver(([entry]) => {
    if (entry.contentRect.width > 0 && entry.contentRect.width !== composerWidth) {
      composerWidth = entry.contentRect.width;
      sizeQuestion();
    }
  }).observe(question);
  function closePicker(returnFocus = false) {
    picker.hidden = true;
    $('model-view').hidden = true;
    $('agent-view').hidden = false;
    trigger.setAttribute('aria-expanded', 'false');
    if (returnFocus) trigger.focus();
  }
  function placePicker() {
    // The composer sits mid-screen in an empty chat and near the bottom in a conversation.
    const rect = trigger.getBoundingClientRect();
    const above = rect.top - 18;
    const below = innerHeight - rect.bottom - 18;
    if (!$('model-view').hidden) {
      const rows = Math.floor((Math.max(above, below) - 114) / 36);
      const count = agents[current().agent].models.length;
      picker.style.setProperty('--model-height', Math.max(2, Math.min(10, rows, count)) * 36 + 'px');
    }
    const openUp = above >= picker.scrollHeight + 2 || above >= below;
    picker.style.maxHeight = Math.max(100, openUp ? above : below) + 'px';
    picker.style.top = (openUp ? rect.top - picker.offsetHeight - 8 : rect.bottom + 8) + 'px';
    picker.style.left = Math.max(10, Math.min(rect.right + 36, innerWidth - 10) - picker.offsetWidth) + 'px';
  }
  trigger.onclick = () => {
    if (!picker.hidden) return closePicker(true);
    picker.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    placePicker();
    (picker.querySelector('[aria-pressed=true]') || picker.querySelector('button')).focus({ preventScroll: true });
  };
  function outsidePicker(e) {
    if (!picker.hidden && !picker.contains(e.target) && !trigger.contains(e.target)) closePicker();
  }
  document.addEventListener('pointerdown', outsidePicker);
  document.addEventListener('focusin', outsidePicker);
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !picker.hidden) {
      event.preventDefault();
      if (!$('model-view').hidden) backToAgents();
      else closePicker(true);
    }
  });
  window.addEventListener('resize', () => {
    if (!picker.hidden) placePicker();
  });
  $('picker-done').onclick = () => closePicker(true);
  $('agent-model-refresh').onclick = () => window.redeRefreshModels(agents[current().agent].id);
  window.addEventListener('rede:models-changed', ({ detail }) => {
    if (agents[current()?.agent]?.id === detail.agent) refreshAgent();
  });

  function controls() {
    closePicker();
    const t = current();
    if (!Object.hasOwn(agents, t.agent) || (available.length && !available.includes(t.agent)))
      Object.assign(t, { agent: available[0] || Object.keys(agents)[0], model: 'Auto', effort: 'Auto' });
    if (!Object.hasOwn(modes, t.mode)) t.mode = 'Chat';
    role.value = t.mode;
    depthControls(t);
    $('role-icon').innerHTML = icon(modes[t.mode].icon);
    $('agent-list').innerHTML = available.length
      ? available
          .map(
            (name) =>
              `<button data-agent="${escape(name)}" name="agent" value="${escape(name)}">${logo(name)}${escape(name)}${icon('check')}</button>`,
          )
          .join('')
      : '<p>No compatible CLI detected. Install a supported CLI and restart rede.</p>';
    $('agent-settings').hidden = !available.length;
    refreshAgent();
  }
  function refreshAgent() {
    const t = current();
    const a = agents[t.agent];
    // Older conversations stored the display names of Claude aliases.
    if (a.id === 'claude' && ['Sonnet', 'Opus', 'Haiku'].includes(t.model)) t.model = t.model.toLowerCase();
    // Keep a saved id available if discovery does not return it.
    if (t.model && !a.models.includes(t.model)) a.models.push(t.model);
    if (!a.efforts.includes(t.effort)) t.effort = 'Auto';
    const refresh = $('agent-model-refresh');
    refresh.disabled = a.id === 'antigravity' || a.modelStatus === 'loading';
    refresh.textContent = a.modelStatus === 'loading' ? 'Loading...' : a.modelStatus === 'failed' ? 'Retry' : 'Refresh';
    trigger.innerHTML = (available.length ? logo(t.agent) : icon('sparkles')) + icon('chevron-down');
    trigger.title = available.length ? `${t.agent} · ${t.model} · ${t.effort} effort` : 'No agents detected';
    trigger.setAttribute('aria-label', 'Choose agent, model and effort. ' + trigger.title);
    for (const button of $('agent-list').children) {
      if (button.dataset.agent) button.setAttribute('aria-pressed', String(button.dataset.agent === t.agent));
    }
    $('agent-model').querySelector('span').textContent = t.model;
    $('agent-effort').innerHTML = a.efforts.map(value =>
      `<button aria-pressed="${t.effort === value}" ${a.efforts.length === 1 ? 'disabled' : ''}>${value}</button>`
    ).join('');
    if (!$('model-view').hidden) renderModels();
  }
  $('agent-list').onclick = (e) => {
    const agent = e.target.closest('button')?.dataset.agent;
    if (!agent || agent === current().agent) return;
    Object.assign(current(), { agent, model: 'Auto', effort: 'Auto' });
    refreshAgent();
    window.redeSources?.sync(current());
    save();
  };
  function setChoice(name, value) {
    current()[name] = value;
    refreshAgent();
    window.redeSources?.sync(current());
    save();
  }
  $('agent-effort').onclick = (event) => {
    if (event.target.tagName !== 'BUTTON') return;
    setChoice('effort', event.target.textContent);
    $('agent-effort').querySelector('[aria-pressed=true]').focus();
  };
  const query = $('model-query');
  const modelList = $('model-list');
  let activeModel = -1;
  function highlightModel(index) {
    modelList.children[activeModel]?.classList.remove('highlight');
    const row = modelList.children[index];
    activeModel = row ? index : -1;
    if (!row) return query.removeAttribute('aria-activedescendant');
    row.classList.add('highlight');
    query.setAttribute('aria-activedescendant', row.id);
    row.scrollIntoView({block: 'nearest'});
  }
  function renderModels() {
    const thread = current();
    const provider = agents[thread.agent];
    const filter = query.value.trim().toLowerCase();
    const matches = provider.models.filter(id => id.toLowerCase().includes(filter));
    $('model-title').innerHTML = logo(thread.agent) + escape(thread.agent);
    $('model-count').textContent = matches.filter(id => id !== 'Auto').length;
    $('model-empty').hidden = matches.length > 0;
    modelList.innerHTML = matches.map((id, i) =>
      `<div role="option" data-index="${i}" id="model-row-${i}" aria-selected="${thread.model === id}" data-model="${escape(id)}">
        ${id === 'Auto' ? icon('sparkles') + 'Auto <small>Agent default</small>' : `<span>${escape(id)}</span>`}
        ${thread.model === id ? icon('check') : ''}
      </div>`).join('');
    placePicker();
    modelList.scrollTop = 0;
    highlightModel(Math.max(0, matches.indexOf(thread.model)));
  }
  $('agent-model').onclick = () => {
    $('agent-view').hidden = true;
    $('model-view').hidden = false;
    query.value = '';
    renderModels();
    query.focus({preventScroll: true});
  };
  function backToAgents() {
    $('model-view').hidden = true;
    $('agent-view').hidden = false;
    placePicker();
    $('agent-model').focus({preventScroll: true});
  }
  $('model-back').onclick = backToAgents;
  function chooseModel(row) {
    if (!row) return;
    backToAgents();
    setChoice('model', row.dataset.model);
  }
  modelList.onpointermove = event => {
    const row = event.target.closest('[data-model]');
    if (row && event.pointerType === 'mouse') highlightModel(Number(row.dataset.index));
  };
  modelList.onclick = event => chooseModel(event.target.closest('[data-model]'));
  query.oninput = renderModels;
  query.onkeydown = event => {
    if (event.isComposing) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      chooseModel(modelList.children[activeModel]);
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      highlightModel(Math.max(0, Math.min(modelList.children.length - 1, activeModel + step)));
    }
  };
  function assets() {
    return `<div class="assets">${kinds.map((k, i) => `<button data-tool="${k}">${icon(icons[i])}${['Notes', 'Flashcards', 'Quiz', 'Exam'][i]}</button>`).join('')}</div>`;
  }
  function example() {
    return `<h2>One comparison at a time</h2><p>Think of a binary search tree as a series of signposts. At each node, <b>smaller values go left</b> and <b>larger values go right</b>.</p>
  <div class="example"><span class="trace-label">${icon('activity')} Search trace</span><strong>Find 6 in the tree</strong>
  <div class="path"><b>8</b><span>left</span><b>3</b><span>right</span><b>6</b></div>
  Go left at 8, then right at 3. We found 6 in three comparisons.</div>
  <p>Each choice skips an entire branch. In a balanced tree, that makes search <b>O(log n)</b>. Can you trace the path to 10?</p>${assets()}`;
  }
  function answer(m, i) {
    if (m.example) return example();
    if (m.error) return '<div class="msg">' + escape(m.text) + '</div>' +
      (current().messages[i - 1]?.role === 'user' ? `<div class="assets"><button data-try-again="${i}">Try again</button></div>` : '');
    const t = current();
    const latestTutor = m.depth && i === t.messages.length - 1 && t.mode === 'Tutor';
    const body = window.redeSources?.renderReply(m, i) ?? window.redeProse(m.text);
    return (
      depthSummary(m.depth) +
      body + window.redeProposals.html(t, m, i, save) +
      (latestTutor ? depthActions(m.depth) : '') +
      '<div class="assets"><button data-note="' +
      i +
      '">' +
      icon('book-open') +
      'Save as note</button>' +
      (demo ? '' : '<button data-deck="' + i + '">' + icon('layers') + 'Generate flashcards</button>') +
      '</div>'
    );
  }
  window.redeGenerateCards = async (thread, source, sections = [], noteId) => {
    const prompt = window.redeNotes.cardsPrompt({source, sections, style: window.redeNotes.resolveStyle(state.preferences, thread.course)});
    if (typeof prompt !== 'string') throw new Error('Choose a shorter passage so I can use all of it.');
    const value = await run(prompt, thread, false, 'Flashcards');
    return window.redeAddMaterial(thread, 'Cards', value, noteId ? {noteId} : undefined);
  };
  $('messages').onclick = async (e) => {
    const button = e.target.closest('button');
    if (!button) return;
    const { note, deck, depth, tryAgain } = button.dataset;
    if (tryAgain !== undefined) {
      const t = current();
      const index = Number(tryAgain);
      const user = t.messages[index - 1], failed = t.messages[index];
      if ($('send').disabled || !failed?.error || user?.role !== 'user' || retryLoading.has(t) ||
          (retrying.has(t) && document.querySelector('#source-review .rd-review'))) return;
      retrying.set(t, { user, failed });
      if (question.value === user.text) {
        question.value = '';
        setDraft(t, '');
        sizeQuestion();
      }
      button.disabled = true;
      retryLoading.add(t);
      try {
        const action = user.depthAction || 'send';
        if (window.redeSources && (await window.redeSources.begin(t, user.text, action))) return;
        await deliver(t, user.text, action);
      } finally {
        retryLoading.delete(t);
        button.disabled = false;
      }
      return;
    }
    if (depth === 'stay') {
      const t = current();
      t.depth.offer = false;
      t.depth.declined = true;
      t.messages.at(-1).depth.offer = false;
      save();
      messages();
      return;
    }
    if (depth) return send(depth);
    if (note === undefined && deck === undefined) return;
    const t = current(),
      text = t.messages[note ?? deck].text;
    const kind = deck === undefined ? 'Notes' : 'Cards';
    try {
      button.disabled = true;
      const value =
        kind === 'Notes'
          ? text
          : await window.redeGenerateCards(t, text);
      const sourceMessage = t.messages[note ?? deck];
      const noteText = kind === 'Notes' && Array.isArray(sourceMessage.citations)
        ? sourceMessage.text.replace(/\[((?:S\d+)(?:\s*,\s*S\d+)*)\]/g, (_label, group) =>
            group.split(/\s*,\s*/).map((key) => {
              const citation = sourceMessage.citations.find((item) => item.label === key);
              return citation ? `(Source: ${citation.title || 'Course source'}${citation.section ? `, ${citation.section}` : ''})` : `[${key}]`;
            }).join(' '),
          )
        : value;
      if (kind === 'Cards') window.redeCardNotice = window.redeNotes.addedText(value);
      else return window.redeNoteStyle.draft(t, { source: noteText, title: t.title, reference: {
        role: t.messages[note].mode || t.mode || 'Chat',
        agent: t.messages[note].agent || t.agent || '',
        threadId: t.id,
        ...(t.messages[note].date && { date: t.messages[note].date }),
      }});
      if (current() === t) study(kind);
    } catch (err) {
      showError(err);
    } finally {
      button.disabled = false;
    }
  };
  function messageHtml(m, i) {
    return m.role === 'user'
      ? `<div class="msg user">${escape(m.text)}</div>`
      : `<div class="answer"><div class="row speaker">${logo(m.agent)}${escape(m.agent)} <small>${m.error ? 'Failed' : demo ? 'Sample reply' : escape(m.mode || 'Chat')}</small></div>${answer(m, i)}</div>`;
  }
  function appendReply(t, reply) {
    const feed = $('feed');
    const follow = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 48;
    $('job')?.remove();
    $('messages').querySelector('.live-answer')?.remove();
    $('messages').insertAdjacentHTML('beforeend', messageHtml(reply, t.messages.length - 1));
    void window.redeMedia?.hydrate($('messages'), {thread:t});
    $('reply-announcement').textContent = reply.text;
    $('send').disabled = !available.length;
    if (follow) feed.scrollTop = feed.scrollHeight;
    if (question.value !== t.draft) {
      question.value = t.draft;
      sizeQuestion();
    }
  }
  function messages(bottom = false) {
    const t = current(),
      pending = jobs.find((j) => j.threadId === t.id && !j.end && j.main);
    $('chat').classList.toggle('welcome', !t.messages.length);
    $('messages').innerHTML = t.messages.map(messageHtml).join('') ||
      `<div class="welcome-title">${leaf}<h2>What are we learning today?</h2></div>${assets()}`;
    void window.redeMedia?.hydrate($('messages'), {thread:t});
    if (pending) window.redeLive.attach(pending.id, () => cancelJob(pending));
    $('send').disabled = !!pending || !available.length;
    if (bottom) $('feed').scrollTop = $('feed').scrollHeight;
  }
  function open(id, keep = panel && !narrow()) {
    modal.close();
    window.redeNoteStyle?.close();
    state.current = id;
    if (innerWidth <= 1020) shell.classList.add('collapsed');
    question.value = current().draft;
    sizeQuestion();
    $('commands').hidden = question.value !== '/';
    tree();
    heading();
    controls();
    messages(!current().messages.some((m) => m.example) || current().messages.length > 2);
    window.redeSources?.openThread(current());
    if (keep) study(tab);
    else closeStudy();
    save();
  }
  function study(kind) {
    modal.close();
    panel = true;
    tab = kind;
    $('study').hidden = false;
    $('tools').classList.add('active');
    $('tabs').innerHTML = kinds
      .map((k) => `<button class="${k === tab ? 'active' : ''}" data-tool="${k}">${k}</button>`)
      .join('');
    window.renderStudy($('document'), tab, current());
    save();
  }
  function closeStudy() {
    panel = false;
    shell.classList.remove('full');
    $('study').hidden = true;
    $('tools').classList.remove('active');
    save();
  }
  document.addEventListener('click', (e) => {
    const k = e.target.closest('[data-tool]')?.dataset.tool;
    if (k) study(k);
  });
  $('tools').onclick = () => (panel ? closeStudy() : study(tab));
  $('close').onclick = closeStudy;
  $('wide').onclick = () => shell.classList.toggle('full');
  $('grip').onpointerdown = (e) => {
    e.target.setPointerCapture(e.pointerId);
    e.target.onpointermove = (event) =>
      shell.style.setProperty('--width', Math.max(350, innerWidth - event.clientX) + 'px');
    e.target.onlostpointercapture = () => {
      e.target.onpointermove = null;
      save();
    };
  };
  $('collapse').onclick = $('expand').onclick = $('shade').onclick = () => shell.classList.toggle('collapsed');
  $('new').onclick = () => create();
  $('add').onclick = () => {
    popup(
      'Study tools',
      assets() + '<button id="attach">' + icon('paperclip') + 'Insert text file (.txt, .md, .csv)</button>',
    );
    $('attach').onclick = () => {
      modal.close();
      $('file').click();
    };
  };
  $('file').onchange = async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    const t = current();
    e.target.value = '';
    if (f.size > 15000) return showError('Choose a text file under 15 KB.');
    setDraft(t, t.draft + '\n' + (await f.text()));
    if (current() === t) {
      question.value = t.draft;
      sizeQuestion();
    }
    save();
  };

  function search(notes = false) {
    popup(
      notes ? 'Notebook' : 'Search workspace',
      `<input id="query" type="search" placeholder="Search conversations and notes"><select aria-label="Filter" id="filter">${options(['All', 'Pinned', 'Archived', ...kinds, ...Object.keys(agents)], notes ? 'Notes' : 'All')}</select><select id="scope" aria-label="Course filter"><option value="">All courses</option>${state.courses.map((c) => `<option value="${escape(c.id)}">${escape(c.title)}</option>`).join('')}</select><div id="results"></div><div id="history-results"></div>`,
    );
    if (notes) {
      content.insertAdjacentHTML(
        'afterbegin',
        '<button id="blank">' + icon('plus') + 'New standalone note</button>',
      );
      $('blank').onclick = () => {
        const note = thread(crypto.randomUUID(), 'Untitled note');
        note.document = true;
        state.threads.unshift(note);
        open(note.id, false);
        study('Notes');
        $('document').querySelector('[data-study=edit]').click();
        $('document').querySelector('input').select();
      };
    }
    let timer;
    function update() {
      const scope = $('scope').value;
      const history = $('history-results');
      history.replaceChildren();
      clearTimeout(timer);
      const q = $('query').value.toLowerCase(),
        f = $('filter').value;
      if (!demo && f === 'All' && q.trim())
        timer = setTimeout(async () => {
          try {
            const matches = await invoke('rede_conversation_search', { query: q });
            if (
              !history.isConnected ||
              $('query').value.toLowerCase() !== q ||
              $('scope').value !== scope ||
              $('filter').value !== f
            )
              return;
            for (const row of matches) {
              if (scope && scope !== row.courseId) continue;
              const btn = document.createElement('button');
              btn.textContent =
                (state.courses.find((c) => c.id === row.courseId)?.title || 'General') + ' · ' + row.snippet;
              btn.onclick = () => {
                modal.close();
                window.redeCourseOpen(row.courseId, 'chat');
              };
              history.append(btn);
            }
            if (history.childElementCount && !$('results').querySelector('button')) $('results').replaceChildren();
          } catch {
            history.textContent = 'Course history unavailable.';
          }
        }, 180);
      const results = [];
      for (const t of state.threads) {
        if (!!t.archived !== (f === 'Archived') || (scope && t.course !== scope)) continue;
        if ((f === 'Pinned' && !t.pinned) || (agents[f] && t.agent !== f)) continue;
        if (f !== 'Notes' && kinds.includes(f) && !window.redeHas(t, f)) continue;
        const courseTitle = course(t)?.title;
        const matches = (...parts) => parts.join(' ').toLowerCase().includes(q);
        const row = (title, mark, sub, index = '') =>
          `<button data-result="${escape(t.id)}" data-note-index="${index}">${icon(mark)}${escape(title)}<small class="end">${escape(sub)}</small></button>`;
        if (f !== 'Notes' && matches(t.title, courseTitle, t.draft, ...t.messages.map((m) => m.text))) {
          results.push(
            row(t.title, kinds.includes(f) ? icons[kinds.indexOf(f)] : 'message-square', courseTitle || 'Chat'),
          );
        }
        if (f === 'Notes' || (f === 'All' && q)) {
          for (const n of window.redeNotebook(t)) {
            if (matches(t.title, courseTitle, n.title, n.body))
              results.push(row(n.title, icons[0], courseTitle || t.title, n.index));
          }
        }
      }
      $('results').innerHTML = results.join('') || '<p>No results</p>';
      $('results').onclick = (e) => {
        const data = e.target.closest('button')?.dataset;
        if (!data) return;
        if (data.noteIndex !== '') {
          const target = state.threads.find((t) => t.id === data.result);
          const selected = target && window.redeSelectNote(target, Number(data.noteIndex));
          if (!selected) {
            popup('Finish your draft', 'Save or cancel the open draft before switching notes.');
            return;
          }
          open(data.result, false);
          study('Notes');
        } else {
          open(data.result, false);
          if (f === 'Archived') $('crumb').click();
          else if (kinds.includes(f)) study(f);
        }
      };
    }
    $('query').oninput = $('scope').onchange = $('filter').onchange = update;
    update();
    $('query').focus();
  }
  $('search').onclick = () => search();
  $('library').onclick = () => search(true);
  const label = (id) => Object.keys(agents).find((a) => agents[a].id === id);
  let available = Object.keys(agents);
  $('settings').onclick = () => {
    const [lead, checker] = state.roles;
    popup(
      'Council settings',
      `<p>One subscription can write and check questions. The checker solves them in a fresh session without seeing the answer key. A second provider may catch shared mistakes.</p>
    <form><label>Lead tutor<select>${options(available, lead)}</select></label>
    <label>Checker<select>${options(['Same as lead', ...available], checker)}</select></label>
    <small>${demo ? 'Demo preferences stay in this browser.' : 'Applies to course authoring and assessment checks. New chats start with the lead tutor.'}</small>
    <button class="primary" ${available.length ? '' : 'disabled'}>${available.length ? 'Save roles' : 'No compatible CLI found'}</button></form>`,
    );
    content.querySelector('form').onsubmit = async (e) => {
      e.preventDefault();
      const [lead, checker] = Array.from(content.querySelectorAll('select'), (s) => s.value);
      try {
        if (!demo)
          await invoke('council_action', {
            action: { type: 'configure', lead: agents[lead].id, checker: (agents[checker] || agents[lead]).id },
          });
        state.roles = [lead, checker];
        save();
        modal.close();
      } catch (err) {
        showError(err);
      }
    };
  };
  function activity() {
    popup('Agent activity', '<div id="jobs"></div><div id="runs"></div>');
    if (!demo) {
      const runs = $('runs');
      invoke('rede_recent_runs')
        .then((rows) => {
          runs.innerHTML =
            '<h3>Course activity</h3>' +
            rows
              .map((r) => `<button data-run="${escape(r.runId)}">${escape(r.stage)} · ${escape(r.state)}</button>`)
              .join('');
          runs.onclick = () => {
            modal.close();
            window.redeCourseOpen('', 'council');
          };
        })
        .catch(() => {
          runs.textContent = 'Course history unavailable.';
        });
    }
    renderJobs();
  }
  function jobStatus(j) {
    const elapsed = Math.round(((j.end || Date.now()) - j.start) / 1000);
    const times = state.timings[j.key] || [];
    const estimate = Math.round(times.reduce((a, b) => a + b, 0) / times.length) - elapsed;
    const eta = times.length < 3 ? 'Estimating…' : estimate > 0 ? '~' + estimate + 's remaining' : 'Finishing…';
    return `${j.interrupted ? 'Interrupted' : j.cancelled ? 'Cancelled' : j.error ? 'Failed' : j.end ? 'Completed' : eta} · ${j.interrupted ? 'Started ' + new Date(j.start).toLocaleString() : elapsed + 's elapsed'} · ${j.model} / ${j.effort}`;
  }
  function renderJobs() {
    if (!modal.open || !$('jobs')) return;
    $('jobs').innerHTML =
      jobs
        .map((j) => {
          const t = state.threads.find((t) => t.id === j.threadId);
          if (!t) return '';
          return `<article class="${j.end ? 'finished' : 'working'}"><strong>${escape(j.agent)} · ${escape(j.type)}</strong>
      <p>${escape(j.task)}</p><small class="${j.interrupted ? 'status-warning' : j.error ? 'status-error' : j.end ? 'status-success' : ''}" data-status="${escape(j.id)}">${escape(jobStatus(j))}</small>
      <button data-job-id="${escape(j.id)}">${icon('arrow-up-right')}${escape(t.title)}</button>
      ${!j.end && !demo ? `<button data-job-id="${escape(j.id)}" data-cancel>Cancel</button>` : ''}
      ${j.main && (j.error || j.interrupted) && j.prompt ? `<button data-job-id="${escape(j.id)}" data-retry>Review &amp; retry</button>` : ''}</article>`;
        })
        .join('') || '<p class="hint">No recent activity. Send a message to track the response here.</p>';
    $('jobs').onclick = async (e) => {
      const button = e.target.closest('button');
      const j = jobs.find((job) => job.id === button?.dataset.jobId);
      if (!j) return;
      if (button.hasAttribute('data-cancel')) {
        try {
          await cancelJob(j);
        } catch (err) {
          showError(err);
        }
        return;
      }
      const t = state.threads.find((t) => t.id === j.threadId);
      if (button.hasAttribute('data-retry')) {
        if (t.draft && t.draft !== j.prompt)
          return popup('Draft already in progress', 'Save or send your current draft before retrying.');
        setDraft(t, j.prompt);
      }
      open(t.id, false);
      question.focus();
    };
  }
  $('activity').onclick = activity;
  setInterval(() => {
    if (!modal.open) return;
    for (const status of modal.querySelectorAll('#jobs .working [data-status]'))
      { const job = jobs.find((item) => item.id === status.dataset.status); if (job) status.textContent = jobStatus(job); }
  }, 1000);
  async function sample(prompt, mode, plan) {
    await new Promise((resolve) => setTimeout(resolve, 2400));
    if (plan) return window.redeDepth.sample(plan, prompt);
    if (prompt.includes('Describe how this sample presents information.')) return JSON.stringify({layout:'bullets', detail:'short', examples:'numbered', emphasis:'terms', sections:null});
    if (prompt.includes('study note using the supplied material') || prompt.includes('Rewrite this existing note')) {
      const headings = prompt.match(/in this order: ([^\n]+)/)?.[1]?.split(', ') || ['Introduction', 'Examples', 'Key points'];
      return headings.map((h, i) => `## ${h}\n\n${['This note explains the topic in the supplied material.', 'Use the supplied example to practise the idea.', 'Review the main facts and their meaning.'][i % 3]}`).join('\n\n');
    }
    const q = prompt.split('Question: ').at(-1).toLowerCase();
    if (mode === 'Examiner')
      return 'A binary search tree has root 8, with 3 on the left and 10 on the right. To find 6, which branch would you take first, and why?';
    if (mode === 'Reviewer')
      return 'When you explain a search, give the reason for each turn. For example, “6 is smaller than 8, so go left.” Include the number of comparisons.';
    if (/10|ten/.test(q))
      return 'Yes, 10 is greater than 8. Go right from the root and you find 10 in two comparisons.';
    if (/balance|complex|log/.test(q))
      return 'A balanced tree roughly halves the remaining search space at each level. If all nodes lean to one side, you might visit every node instead. That changes O(log n) to O(n).';
    if (/find 6|six/.test(q))
      return 'From 8 go left to 3, then right to 6. That takes three comparisons. Try clicking 6 in the diagram to see the path.';
    if (/tree|node|find|search|left|right|example/.test(q))
      return 'Try finding 14. Start at 8 and go right to 10. Since 14 is greater than 10, go right once more. You visited 8 → 10 → 14.';
    return 'This browser preview has sample replies about binary search trees. Try “How do I find 14?” or “Why does balance matter?” The desktop app uses your selected CLI for open-ended questions.';
  }
  const dispatched = new Set();
  const retrying = new WeakMap();
  const retryLoading = new WeakSet();
  async function cancelJob(job) {
    if (job.end || job.cancelled) return;
    job.cancelled = true;
    window.redeLive.end(job.id);
    if (dispatched.has(job.id)) {
      try { await window.redeCancel(job.id); } catch { /* The request will still be ignored. */ }
    }
  }
  async function run(
    prompt,
    t,
    main = false,
    type = main ? 'Chat' : 'Study question',
    { action = 'send', sideDepth, cited, reply: replyTarget, title, onJob } = {},
  ) {
    const { agent, model, effort } = t;
    const mode = main && Object.hasOwn(modes, t.mode) ? t.mode : 'Chat';
    const depthSetting = t.depthMode || 'auto';
    if (main) type = mode;
    const job = {
      id: crypto.randomUUID(),
      threadId: t.id,
      prompt: main ? prompt : undefined,
      type,
      agent,
      model,
      effort,
      main,
      start: Date.now(),
      task: title || prompt.split('Question: ').at(-1).slice(0, 120),
      key: [agent, model, effort, type].join('/'),
    };
    jobs.unshift(job);
    onJob?.(job.id);
    if (main) window.redeLive.start(job.id, agent, !!cited);
    tree();
    renderJobs();
    if (main) messages(true);
    try {
      save();
      await window.redeStorage.flush();
      let plan;
      let instruction = modes[mode].prompt;
      if (mode === 'Tutor') {
        const evidence = demo ? undefined : await window.redeDepth.evidence(t);
        plan = window.redeDepth.plan({
          preferences: state.preferences,
          thread: { ...t, depthMode: depthSetting },
          prompt,
          action,
          evidence,
        });
        instruction += '\n' + plan.instruction;
      }
      if (job.cancelled) throw Error('Request cancelled.');
      dispatched.add(job.id);
      const result = cited
        ? await window.redeSources.citedChat({
            requestId: job.id,
            threadId: main ? t.id : null, includeProposals: main,
            agent,
            model,
            effort,
            prompt: instruction ? instruction + '\n\nLearner message:\n' + prompt : prompt,
            history: main ? chatHistory(t.messages.slice(0, -1)) : [],
            courseId: cited.courseId,
            passages: cited.passages,
            courseOnly: cited.courseOnly,
          })
        : demo
          ? await sample(prompt, mode, plan || sideDepth)
          : await window.redeSend({
              requestId: job.id,
              threadId: main ? t.id : null, includeProposals: main,
              agent,
              model,
              effort,
              prompt: instruction ? instruction + '\n\nLearner message:\n' + prompt : prompt,
              history: main ? chatHistory(t.messages.slice(0, -1)) : [],
            });
      if (job.cancelled) throw Error('Request cancelled.');
      if (plan) {
        const { instruction: _prompt, ...savedDepth } = plan;
        t.depth = savedDepth;
        window.redeDepth.remember((state.preferences ??= {}), savedDepth);
      }
      const times = (state.timings[job.key] ??= []);
      times.push((Date.now() - job.start) / 1000);
      if (times.length > 10) times.shift();
      if (replyTarget && Array.isArray(result?.proposals)) replyTarget.proposals = result.proposals;
      if (cited) {
        if (replyTarget) {
          replyTarget.citations = Array.isArray(result?.citations) ? result.citations : [];
          replyTarget.removed = Number(result?.removed) || 0;
          replyTarget.courseId = cited.courseId;
        }
        return typeof result?.text === 'string' ? result.text : '';
      }
      return typeof result?.text === 'string' ? result.text : result;
    } catch (e) {
      job.error = true;
      job.cancelled = job.cancelled || /cancelled/i.test(String(e.message || e));
      throw e;
    } finally {
      dispatched.delete(job.id);
      if (main) window.redeLive.end(job.id, false);
      job.end = Date.now();
      updateActivity();
      renderJobs();
      save();
    }
  }
  window.redeAsk = (prompt, t, sideDepth, options = {}) => run(prompt, t, false, 'Study question', { sideDepth, ...options });
  window.redeNoteContext = () => ({preferences: (state.preferences ??= {}), courses: state.courses, save});
  window.redeNoteCancel = id => { const job = jobs.find(j => j.id === id); if (job) void cancelJob(job); };
  window.redeShowNotes = t => { if (current() === t) study('Notes'); };
  async function deliver(t, prompt, action = 'send', options = {}) {
    const candidate = retrying.get(t);
    const retry = candidate && candidate.user.text === prompt && (candidate.user.depthAction || 'send') === action && takeRetryPair(t, candidate) ? candidate : null;
    retrying.delete(t);
    if (action === 'send' && !retry) {
      setDraft(t, '');
      if (current() === t) {
        question.value = '';
        sizeQuestion();
        $('commands').hidden = true;
      }
    }
    if (t.title === 'New chat') t.title = prompt.slice(0, 42);
    t.messages.push(retry ? retry.user : { role: 'user', text: prompt, ...(action !== 'send' && { depthAction: action }) });
    heading();
    save();
    const reply = { agent: t.agent, role: 'assistant', mode: t.mode };
    try {
      reply.text = await run(prompt, t, true, t.mode, {
        action,
        cited: options.cited,
        reply,
      });
      if (options.general) reply.general = true;
      if (reply.mode === 'Tutor') {
        const { level, label, why, offer, detour } = t.depth;
        reply.depth = { level, label, why, offer, detour };
      }
    } catch (e) {
      reply.error = true;
      reply.text = String(e.message || e);
      if (action === 'send' && !retry && !t.draft) setDraft(t, prompt);
    }
    reply.date = Date.now();
    t.messages.push(reply);
    save();
    if (current() === t) appendReply(t, reply);
  }
  async function send(action = 'send') {
    const t = current(),
      prompt = action === 'send' ? question.value.trim() : depthPrompts[action];
    if (!prompt) return;
    retrying.delete(t);
    const command = ['/notes', '/flashcards', '/quiz', '/exam'].indexOf(prompt.toLowerCase());
    if (command < 0 && $('send').disabled) return;
    if (command >= 0) {
      if (action === 'send') {
        setDraft(t, '');
        question.value = '';
        sizeQuestion();
        $('commands').hidden = true;
      }
      study(kinds[command]);
      save();
      return;
    }
    if (window.redeSources && (await window.redeSources.begin(t, prompt, action))) return;
    await deliver(t, prompt, action);
  }
  $('send').onclick = () => send();
  question.oninput = () => {
    sizeQuestion();
    setDraft(current(), question.value);
    $('commands').hidden = question.value !== '/';
    window.redeSources?.promptChanged(current());
  };
  $('commands').innerHTML = assets();
  $('commands').onclick = () => {
    question.value = '';
    setDraft(current(), '');
    sizeQuestion();
    $('commands').hidden = true;
    save();
  };
  question.onkeydown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      send();
    }
  };
  document.onkeydown = (e) => {
    if (document.querySelector('dialog[open]') || shell.inert) return;
    if ((e.metaKey || e.ctrlKey) && ['k', 'j'].includes(e.key.toLowerCase())) {
      e.preventDefault();
      window.redeNoteStyle?.close();
      if (e.key.toLowerCase() === 'k') search();
      else create();
    }
  };
  window.redeRefreshCourses = async () => {
    const [courses, council] = await Promise.all([
      invoke('list_courses'),
      invoke('council_view'),
    ]);
    state.courses = courses.map(({ id, title }) => ({ id, title }));
    available = council.agents
      .filter((a) => a.mode === 'automatic' || a.mode === 'pending' || a.pending === true)
      .map((a) => label(a.id))
      .filter(Boolean);
    state.roles = [
      label(council.lead) || 'Claude Code',
      council.checker === council.lead ? 'Same as lead' : label(council.checker) || 'Same as lead',
    ];
    for (const c of state.courses) {
      if (!state.threads.some((t) => t.course === c.id))
        state.threads.push(thread(crypto.randomUUID(), 'New chat', c.id));
    }
    if (current()) {
      tree();
      heading();
      controls();
      save();
    }
  };
  async function init() {
    const saved = await window.redeStorage.open();
    if (saved) state = { ...initial, ...saved };
    jobs.push(...(state.jobs || []));
    state.jobs = jobs;
    for (const job of jobs)
      if (!job.end) {
        job.end = Date.now();
        job.interrupted = true;
      }
    pruneJobs(jobs);
    const layout = state.layout;
    if (layout) {
      if (kinds.includes(layout.tab)) tab = layout.tab;
      for (const id of layout.collapsed || []) collapsed.add(id);
      if (/^\d+(\.\d+)?px$/.test(layout.width)) shell.style.setProperty('--width', layout.width);
    }
    if (!demo) {
      await window.__TAURI__.event?.listen('rede:turn', ({ payload }) => window.redeLive.receive(payload));
      await window.__TAURI__.event?.listen('rede:agents-changed', () => {
        window.redeLoadModels();
        window.redeRefreshCourses().catch(() => {});
      });
      window.redeLoadModels();
      await window.__TAURI__.event?.listen('tutorio:run-event', ({ payload }) => {
        const runs = $('runs');
        if (!runs || !modal.open || payload.parentId) return;
        let item = Array.from(runs.querySelectorAll('button')).find((b) => b.dataset.run === payload.runId);
        if (!item) {
          item = document.createElement('button');
          item.dataset.run = payload.runId;
          runs.prepend(item);
        }
        const { stage, state, counts } = payload;
        item.textContent = stage + ' · ' + state + (counts.total ? ' · ' + counts.done + '/' + counts.total : '');
      });
      $('foot').textContent = 'Loading your courses and local agents…';
      await window.redeRefreshCourses();
    }
    $('foot').textContent = demo
      ? 'Browser demo · Sample replies · Saved on this device'
      : available.length
        ? 'Local workspace · Your CLI subscription'
        : 'Install and sign in to a supported agent CLI, then restart rede to chat.';
    if (demo && new URLSearchParams(location.search).get('lesson') === 'depth') {
      const lesson = state.threads.find((t) => t.id === 'trees');
      if (lesson) {
        state.current = lesson.id;
        lesson.mode = 'Tutor';
        lesson.draft ||= 'Why does a balanced tree make search faster?';
      }
      // Consume the link once so reloading after a role or thread change keeps the learner's choice.
      const url = new URL(location.href);
      url.searchParams.delete('lesson');
      history.replaceState(null, '', url.href);
    }
    if (innerWidth <= 1020) shell.classList.add('collapsed');
    if (current()) open(state.current, (layout?.panel ?? demo) && !narrow());
    else create();
  }
  window.redeSources?.attach({
    invoke,
    current,
    save,
    deliver,
    retryError(thread, prompt, error, action) {
      const retry = retrying.get(thread);
      if (!retry || retry.user.text !== prompt || (retry.user.depthAction || 'send') !== action || !thread.messages.includes(retry.failed)) return false;
      retry.failed.text = String(error?.message || error);
      retry.failed.date = Date.now();
      retrying.delete(thread);
      save();
      if (current() === thread) messages(true);
      return true;
    },
    refresh() {
      if (current() && retrying.has(current())) setDraft(current(), question.value);
      heading();
      tree();
      if (current()) {
        messages(true);
        question.value = current().draft;
        sizeQuestion();
      }
    },
  });
  shell.inert = true;
  init()
    .then(() => {
      shell.inert = false;
      window.dismissRedeSplash?.(true);
    })
    .catch((err) => {
      window.dismissRedeSplash?.(false);
      if (!$('storage-status').hidden) return;
      showError(err);
      content.insertAdjacentHTML('beforeend', '<p><a href="index.html">Open the course workspace</a></p>');
      modal.onclose = () => location.reload();
    });
})();

'use strict';

const council = { view: null, request: null };
const approvalDialog = elements['approval-dialog'];
// Fired by whichever side resolves a request (this file's modal or the Run pane's cards) so the other re-reads it.
const APPROVALS_CHANGED = 'tutorio:approvals-changed';
const pendingApprovals = {
  items: [],
  poll: null,
  version: 0,
  displayed: null,
  dismissed: null,
  resolving: false,
  restoreFocus: null,
};

function showCouncil() {
  setCurrentCourse(null);
  state.location = 'council';
  showOnly('council');
  elements['council-title'].focus();
  // The Run pane is a React island (run-pane/run-pane.js, built from apps/desktop/run-pane); mount is idempotent.
  window.TutorioRunPane?.mount(document.getElementById('run-pane-root'));
  window.TutorioRunPane?.setActive(true);
  void loadCouncil();
}

function loadCouncil() {
  return requestCouncil(null, 'Loading Council…');
}

function requestCouncil(action, pending, success = '') {
  if (council.request) return council.request;
  const content = elements['council-content'];
  const previousFocus = document.activeElement;
  // Making the content inert and drawing it again drops focus from a control inside it.
  const focusInside = content.contains(previousFocus);
  content.inert = true;
  surfaceStatus('council', pending, { focus: Boolean(action) });
  const request = Promise.resolve()
    .then(() => action ? invoke('council_action', { action }) : invoke('council_view', {}))
    .then((view) => {
      council.view = view;
      renderCouncil(view);
      updatePendingApprovals(view.approvals);
      const restoreFocus = document.activeElement === elements['council-message']
        || (focusInside && document.activeElement === document.body && state.location === 'council');
      surfaceStatus('council', success);
      content.inert = false;
      if (restoreFocus) {
        const next = previousFocus?.id && document.getElementById(previousFocus.id);
        (next || elements['council-title']).focus();
      }
    })
    .catch((error) => {
      const fallback = action ? 'Couldn’t complete the Council action.' : 'Couldn’t load Council.';
      surfaceStatus('council', operationError(error, fallback), { error: true, retry: !action, focus: Boolean(action) && state.location === 'council' });
    })
    .finally(() => {
      content.inert = false;
      council.request = null;
    });
  council.request = request;
  return request;
}

const leadCapableIds = new Set(['claude', 'codex', 'opencode', 'antigravity']);

function roleField(id, title, current, agents, { optional = false, forbiddenId = null } = {}) {
  const label = node('label', title, 'learning-field');
  const select = node('select');
  select.id = id;
  if (optional) {
    const none = node('option', 'No checker');
    none.value = '';
    select.append(none);
  }
  for (const agent of agents) {
    const mode = labelFor(agent.mode);
    const sameAsLead = forbiddenId && agent.id === forbiddenId;
    const usable = ['automatic', 'connected'].includes(agent.mode);
    const text = sameAsLead
      ? `${agent.label} · Same as lead`
      : agent.mode === 'automatic'
        ? agent.label
        : `${agent.label} · ${mode}`;
    const option = node('option', text);
    option.value = agent.id;
    option.dataset.baseLabel = agent.mode === 'automatic' ? agent.label : `${agent.label} · ${mode}`;
    option.dataset.usable = String(usable);
    option.disabled = sameAsLead || (!usable && agent.id !== current);
    select.append(option);
  }
  select.value = current && current !== forbiddenId ? current : '';
  label.append(select);
  return label;
}

function syncCheckerOptions(leadSelect, checkerSelect) {
  const lead = leadSelect.value;
  for (const option of checkerSelect.options) {
    if (!option.value) continue;
    const sameAsLead = option.value === lead;
    const usable = option.dataset.usable === 'true';
    option.disabled = sameAsLead || !usable;
    option.textContent = sameAsLead
      ? `${option.dataset.baseLabel.split(' · ')[0]} · Same as lead`
      : option.dataset.baseLabel;
  }
  if (checkerSelect.value === lead) {
    const replacement = [...checkerSelect.options].find(
      (opt) => opt.value && opt.value !== lead && opt.value !== 'local' && !opt.disabled,
    ) ?? [...checkerSelect.options].find((opt) => opt.value && opt.value !== lead && !opt.disabled);
    checkerSelect.value = replacement?.value ?? '';
  }
}

function renderCouncilSettings(view) {
  const settings = node('section', undefined, 'learning-card learning-feature');
  settings.id = 'council-settings';
  settings.append(node('h3', 'Tutor roles'));
  const hint = node(
    'p',
    'Pick Claude Code, Codex, OpenCode, or Antigravity as lead orchestrator in auto mode (confined to Tutorio tools). The checker must be a different tutor.',
    'learning-meta',
  );
  settings.append(hint);
  const form = node('form', undefined, 'learning-form');
  form.id = 'council-configure';
  const roles = node('div', undefined, 'learning-fields');
  const leadField = roleField(
    'council-lead',
    'Lead tutor (orchestrator)',
    view.lead,
    view.agents.filter(({ id }) => leadCapableIds.has(id)),
  );
  const checkerField = roleField(
    'council-checker',
    'Checker (must differ from lead)',
    view.checker,
    view.agents,
    { optional: true, forbiddenId: view.lead },
  );
  const leadSelect = leadField.querySelector('select');
  const checkerSelect = checkerField.querySelector('select');
  leadSelect.addEventListener('change', () => syncCheckerOptions(leadSelect, checkerSelect));
  roles.append(leadField, checkerField);
  const actions = node('div', undefined, 'learning-actions');
  const save = node('button', 'Save roles', 'button button-primary');
  save.id = 'council-save';
  save.type = 'submit';
  const refresh = surfaceButton('Refresh Council', () => {
    void requestCouncil({ type: 'refresh' }, 'Refreshing Council…', 'Council refreshed.');
  });
  refresh.id = 'council-refresh';
  actions.append(save, refresh);
  form.append(roles, actions);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const lead = document.getElementById('council-lead').value;
    const checker = document.getElementById('council-checker').value || null;
    void requestCouncil({ type: 'configure', lead, checker }, 'Saving tutor roles…', 'Tutor roles saved.');
  });
  settings.append(form);
  return settings;
}

// Low, Auto and High reach each tutor's own effort setting; a tutor with none ignores the level, and the card says so.
function renderThinkingLevel(view) {
  const thinking = view.thinking;
  const section = node('section', undefined, 'learning-card');
  section.id = 'council-thinking';
  section.append(node('h3', 'Thinking level'));
  section.append(node(
    'p',
    'How hard the tutors think on every run. It uses your own tutor accounts, so it costs no Tutorio credits. Each run also has a turn limit, a time limit and a cap on each tool output.',
    'learning-meta',
  ));
  const group = node('fieldset', undefined, 'learning-fields');
  group.append(node('legend', 'Thinking level', 'sr-only'));
  for (const option of thinking.options) {
    const label = node('label', undefined, 'answer-choice');
    const input = node('input');
    input.type = 'radio';
    input.name = 'thinking-level';
    input.id = `thinking-level-${option.id}`;
    input.value = option.id;
    input.checked = thinking.level === option.id;
    input.addEventListener('change', () => {
      void invoke('set_thinking_level', { level: option.id })
        .then(() => requestCouncil(null, 'Saving thinking level…', `Thinking level set to ${option.label}.`))
        .catch((error) => surfaceStatus('council', operationError(error, 'Couldn’t save the thinking level.'), { error: true }));
    });
    const text = node('span');
    text.append(node('strong', option.label), node('br'), document.createTextNode(option.summary));
    label.append(input, text);
    group.append(label);
  }
  section.append(group);
  const unsupported = thinking.agents.filter((agent) => !agent.supported).map((agent) => agent.label);
  if (unsupported.length) {
    section.append(node('p', `The level does nothing for ${unsupported.join(', ')}: Tutorio has no per-run thinking setting to send it.`, 'learning-meta'));
  }
  return section;
}

function renderCouncilAgents(view) {
  const section = node('section', undefined, 'learning-card');
  section.id = 'council-agents';
  section.append(node('h3', 'Available tutors'));
  const list = node('ul', undefined, 'council-list');
  for (const agent of view.agents) {
    const item = node('li', undefined, 'council-entry');
    item.dataset.agentId = agent.id;
    const header = node('div', undefined, 'learning-row');
    header.append(node('h4', agent.label), node('span', labelFor(agent.mode), 'learning-kicker'));
    item.append(header);
    if (agent.detail) item.append(node('p', agent.detail, 'learning-copy'));
    list.append(item);
  }
  section.append(list);
  return section;
}

function agentLabel(view, id) {
  return view.agents.find((agent) => agent.id === id)?.label ?? id;
}

function renderCouncilApprovals(view) {
  const section = node('section', undefined, 'learning-card');
  section.id = 'council-approvals';
  // In the Council view the Run pane's cards are the only approval UI; keep the node so replaceWith still finds it.
  if (state.location === 'council') {
    section.hidden = true;
    return section;
  }
  section.append(node('h3', 'Approval requests'));
  if (!view.approvals.length) {
    section.append(node('p', 'No requests are waiting for a decision.', 'learning-copy'));
    return section;
  }
  const list = node('ul', undefined, 'council-list');
  for (const approval of view.approvals) {
    const item = node('li', undefined, 'council-entry');
    item.dataset.requestId = approval.id;
    item.append(node('h4', approval.action), node('p', agentLabel(view, approval.agent), 'learning-kicker'), node('p', approval.reason, 'learning-copy'));
    const actions = node('div', undefined, 'learning-actions');
    for (const approve of [false, true]) {
      const label = approve ? 'Approve' : 'Deny';
      const button = surfaceButton(label, () => {
        void requestCouncil({ type: 'resolve', requestId: approval.id, approve }, 'Recording decision…', approve ? 'Request approved.' : 'Request denied.');
      }, approve ? 'primary' : 'secondary');
      button.setAttribute('aria-label', `${label} ${approval.action}`);
      actions.append(button);
    }
    item.append(actions);
    list.append(item);
  }
  section.append(list);
  return section;
}

function renderCouncilActivity(view) {
  const section = node('section', undefined, 'learning-card');
  section.id = 'council-activity';
  const header = node('div', undefined, 'learning-row');
  const check = surfaceButton('Check sample material', () => {
    void requestCouncil({ type: 'check_pilot' }, 'Requesting a sample check…');
  });
  check.id = 'council-check-pilot';
  check.disabled = !view.checker;
  header.append(node('h3', 'Activity'), check);
  section.append(header);
  if (!view.activity.length) {
    section.append(node('p', 'No Council activity recorded.', 'learning-copy'));
    return section;
  }
  const list = node('ul', undefined, 'council-list');
  for (const activity of view.activity) {
    const item = node('li', undefined, 'council-entry');
    item.append(node('h4', activity.title), node('p', [agentLabel(view, activity.agent), labelFor(activity.status)].filter(Boolean).join(' · '), 'learning-kicker'));
    if (activity.detail) item.append(node('p', activity.detail, 'learning-copy'));
    list.append(item);
  }
  section.append(list);
  return section;
}

function renderCouncilHandoffs(view) {
  const section = node('section', undefined, 'learning-card');
  section.id = 'council-handoffs';
  section.append(node('h3', 'External handoffs'));
  if (view.externalCommand) {
    section.append(node('p', 'Local ACP command', 'learning-meta'), node('code', view.externalCommand, 'external-command'));
  }
  if (!view.handoffs?.length) {
    section.append(node('p', 'No external handoffs recorded.', 'learning-copy'));
    return section;
  }
  const list = node('ul', undefined, 'council-list');
  for (const handoff of view.handoffs) {
    const item = node('li', undefined, 'council-entry');
    item.dataset.handoffId = handoff.id;
    item.append(node('h4', handoff.title), node('p', [agentLabel(view, handoff.source), labelFor(handoff.status)].filter(Boolean).join(' · '), 'learning-kicker'));
    if (handoff.result) item.append(node('p', handoff.result, 'learning-copy'));
    if (handoff.status === 'queued' || handoff.status === 'failed') {
      if (handoff.preview) {
        const preview = node('details');
        preview.append(node('summary', 'View request'), node('p', handoff.preview, 'learning-copy'));
        item.append(preview);
      }
      item.append(node('p', 'Review sends this request to your selected tutor.', 'learning-meta'));
      item.append(surfaceButton(handoff.status === 'failed' ? 'Retry review' : 'Review handoff', () => {
        void requestCouncil({ type: 'review_handoff', handoffId: handoff.id }, 'Requesting a handoff review…');
      }, 'primary'));
    }
    list.append(item);
  }
  section.append(list);
  return section;
}

function renderCouncil(view) {
  elements['council-content'].replaceChildren(
    renderCouncilSettings(view),
    renderThinkingLevel(view),
    renderCouncilApprovals(view),
    renderCouncilHandoffs(view),
    renderCouncilActivity(view),
    renderCouncilAgents(view),
  );
}

function updatePendingApprovals(items) {
  pendingApprovals.version++;
  pendingApprovals.items = items;
  const count = items.length;
  const trigger = elements['open-approval'];
  const message = count === 1 ? 'Approval requested' : `${count} approvals requested`;
  // The trigger opens the modal, which stays closed in the Council view (the Run pane owns approvals there).
  trigger.hidden = count === 0 || state.location === 'council';
  if (count) trigger.textContent = message;
  const notice = elements['approval-notice'];
  if (notice.textContent !== (count ? message : '')) notice.textContent = count ? message : '';
  const dialogNotice = count ? `${message}. You can review this after closing the dialog.` : '';
  for (const id of ['create-approval-notice', 'dirty-approval-notice']) {
    const notice = elements[id];
    notice.hidden = !count;
    if (notice.textContent !== dialogNotice) notice.textContent = dialogNotice;
  }
  if (!items.some(({ id }) => id === pendingApprovals.dismissed)) pendingApprovals.dismissed = null;
  if (approvalDialog.open && !pendingApprovals.resolving
      && !items.some(({ id }) => id === pendingApprovals.displayed?.id)) {
    approvalDialog.close();
  }
  if (council.view && !council.request) {
    const oldIds = council.view.approvals.map(({ id }) => id).join(',');
    const newIds = items.map(({ id }) => id).join(',');
    if (oldIds !== newIds) {
      council.view = { ...council.view, approvals: items };
      document.getElementById('council-approvals')?.replaceWith(renderCouncilApprovals(council.view));
    }
  }
}

function openPendingApproval(manual = false) {
  if (state.location === 'council' || document.querySelector('dialog[open]') || state.transitioning || council.request) return;
  const request = pendingApprovals.items.find(({ id }) => manual || id !== pendingApprovals.dismissed);
  if (!request) return;
  pendingApprovals.displayed = request;
  pendingApprovals.restoreFocus = document.activeElement;
  elements['approval-agent'].textContent = request.agent;
  elements['approval-action'].textContent = request.action;
  elements['approval-reason'].textContent = request.reason;
  elements['approval-error'].hidden = true;
  approvalDialog.showModal();
}

function pollApprovals() {
  if (pendingApprovals.poll || pendingApprovals.resolving) return;
  const version = pendingApprovals.version;
  pendingApprovals.poll = Promise.resolve()
    .then(() => invoke('council_pending', {}))
    .then((items) => {
      if (version !== pendingApprovals.version || pendingApprovals.resolving || council.request) return;
      updatePendingApprovals(items);
      openPendingApproval();
    })
    .catch(() => {})
    .finally(() => { pendingApprovals.poll = null; });
}

async function decideApproval(approve) {
  const request = pendingApprovals.displayed;
  if (!request || pendingApprovals.resolving) return;
  const errorStatus = elements['approval-error'];
  const controls = [elements['approval-deny'], elements['approval-allow']];
  let resolved = false;
  pendingApprovals.resolving = true;
  controls.forEach((control) => { control.disabled = true; });
  errorStatus.hidden = true;
  try {
    const view = await invoke('council_action', { action: { type: 'resolve', requestId: request.id, approve } });
    council.view = view;
    updatePendingApprovals(view.approvals);
    if (state.location === 'council') {
      document.getElementById('council-approvals')?.replaceWith(renderCouncilApprovals(view));
      document.getElementById('council-activity')?.replaceWith(renderCouncilActivity(view));
    }
    approvalDialog.close();
    resolved = true;
  } catch (error) {
    errorStatus.textContent = operationError(error, 'Couldn’t record the decision. Try again.');
    errorStatus.hidden = false;
  } finally {
    pendingApprovals.resolving = false;
    controls.forEach((control) => { control.disabled = false; });
    // After `resolving` clears, or the listener's pollApprovals would skip itself.
    if (resolved) window.dispatchEvent(new CustomEvent(APPROVALS_CHANGED));
  }
}

// Called from updateLocation (app.js) on every view change: the pane polls only while Council shows.
function syncCouncilPresence() {
  window.TutorioRunPane?.setActive(state.location === 'council');
  updatePendingApprovals(pendingApprovals.items);
}

window.addEventListener(APPROVALS_CHANGED, () => {
  // Our own dispatch (after the modal resolves) lands here too; the re-read is cheap and keeps one code path.
  if (state.location === 'council') {
    if (!council.request) void loadCouncil();
  } else if (pendingApprovals.poll) {
    void pendingApprovals.poll.finally(pollApprovals);
  } else {
    pollApprovals();
  }
});

elements['nav-council'].addEventListener('click', () => {
  if (state.location !== 'council') void transition(showCouncil);
});
elements['retry-council'].addEventListener('click', () => {
  elements['council-title'].focus();
  void loadCouncil();
});
elements['open-approval'].addEventListener('click', () => openPendingApproval(true));
elements['approval-allow'].addEventListener('click', () => void decideApproval(true));
elements['approval-deny'].addEventListener('click', () => void decideApproval(false));
approvalDialog.addEventListener('cancel', (event) => {
  if (pendingApprovals.resolving) {
    event.preventDefault();
    return;
  }
  pendingApprovals.dismissed = pendingApprovals.displayed?.id ?? null;
});
approvalDialog.addEventListener('close', () => {
  const previous = pendingApprovals.restoreFocus;
  if (previous?.isConnected && previous !== document.body && !previous.closest('[hidden]')) previous.focus();
  else if (!elements['open-approval'].hidden) elements['open-approval'].focus();
  else elements['content'].focus();
  pendingApprovals.displayed = null;
  pendingApprovals.restoreFocus = null;
});
pollApprovals();
setInterval(pollApprovals, 2000);

(() => {
  'use strict';
  const theme = window.redeTheme;
  const footer = document.querySelector('#rail footer');
  const settings = document.querySelector('#settings');
  if (!theme || !footer || !settings || !Array.isArray(theme.choices)) return;

  const labels = {
    system: 'Match my system',
    snow: 'Snow',
    night: 'Night',
    parchment: 'Parchment',
    summit: 'Summit'
  };
  const descriptions = {
    system: "Follow your device's light or dark setting.",
    snow: 'For everyday study in a bright room.',
    night: 'For studying after dark.',
    parchment: 'For long reading sessions on a softer background.',
    summit: 'For extra contrast on dim or washed-out screens.'
  };
  const icon = '<svg class="ico rap-icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="8" cy="8" r="3.5"></circle><path d="M8 1.5v1.3M8 13.2v1.3M1.5 8h1.3m10.4 0h1.3M3.4 3.4l.9.9m7.4 7.4.9.9m0-9.2-.9.9m-7.4 7.4-.9.9"></path><path d="M19.5 14.8a6.1 6.1 0 0 1-7.3-7.3 6.2 6.2 0 1 0 7.3 7.3Z"></path></svg>';
  const launcher = document.createElement('button');
  launcher.type = 'button';
  launcher.id = 'appearance';
  launcher.setAttribute('aria-haspopup', 'dialog');
  launcher.innerHTML = `${icon}<span>Appearance</span><small class="rap-current"></small>`;
  footer.insertBefore(launcher, settings);

  const dialog = document.createElement('dialog');
  dialog.className = 'rap-dialog';
  dialog.setAttribute('aria-labelledby', 'rap-title');
  const title = document.createElement('header');
  title.className = 'rap-header';
  title.innerHTML = '<h2 id="rap-title">Appearance</h2><button type="button" class="rap-close" aria-label="Close appearance settings">×</button>';
  const form = document.createElement('form');
  form.className = 'rap-form';
  form.method = 'dialog';
  const fieldset = document.createElement('fieldset');
  fieldset.className = 'rap-options';
  fieldset.innerHTML = '<legend>Theme</legend>';
  const status = document.createElement('p');
  status.className = 'rap-status';
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  status.setAttribute('aria-atomic', 'true');
  const actions = document.createElement('div');
  actions.className = 'rap-actions';
  actions.innerHTML = '<button type="submit" class="rap-done">Done</button>';
  form.append(fieldset, status, actions);
  dialog.append(title, form);
  document.body.append(dialog);

  const preview = choice => choice === 'system'
    ? '<span class="rap-preview-pair" aria-hidden="true"><span class="rap-preview" data-theme="snow"><i></i><b></b><em></em><small></small></span><span class="rap-preview" data-theme="night"><i></i><b></b><em></em><small></small></span></span>'
    : `<span class="rap-preview" data-theme="${choice}" aria-hidden="true"><i></i><b></b><em></em><small></small></span>`;

  for (const choice of theme.choices) {
    if (!labels[choice]) continue;
    const row = document.createElement('label');
    row.className = 'rap-option';
    const id = `rap-${choice}`;
    const descriptionId = `${id}-description`;
    row.innerHTML = `<input type="radio" name="theme" value="${choice}" id="${id}" aria-describedby="${descriptionId}">${preview(choice)}<span class="rap-copy"><span class="rap-label">${labels[choice]}</span><small id="${descriptionId}">${descriptions[choice]}</small>${choice === 'system' ? '<small class="rap-resolved"></small>' : ''}</span>`;
    fieldset.append(row);
  }

  function preference() {
    try { return theme.preference(); } catch { return 'snow'; }
  }
  function current() {
    try { return theme.current(); } catch { return document.documentElement.dataset.theme || 'snow'; }
  }
  function refresh(announce = false) {
    const selected = preference();
    const resolved = current();
    launcher.querySelector('.rap-current').textContent = labels[selected] || labels.snow;
    for (const input of fieldset.querySelectorAll('input')) {
      input.checked = input.value === selected;
      input.closest('.rap-option').classList.toggle('is-selected', input.checked);
    }
    const readout = fieldset.querySelector('.rap-resolved');
    if (readout) readout.textContent = selected === 'system' ? `Currently using ${labels[resolved] || labels.snow}.` : '';
    if (announce && selected === 'system') status.textContent = `Your device appearance changed. Currently using ${labels[resolved] || labels.snow}.`;
  }
  function open() {
    if (document.querySelector('#shell')?.inert || dialog.open) return;
    status.textContent = '';
    refresh();
    dialog.showModal();
    fieldset.querySelector('input:checked')?.focus();
  }
  function close() {
    if (dialog.open) dialog.close();
  }
  launcher.addEventListener('click', open);
  title.querySelector('.rap-close').addEventListener('click', close);
  dialog.addEventListener('click', event => { if (event.target === dialog) close(); });
  dialog.addEventListener('close', () => { launcher.focus(); });
  fieldset.addEventListener('change', event => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement) || input.name !== 'theme') return;
    let saved = false;
    try { saved = theme.set(input.value) === true; } catch { saved = false; }
    refresh();
    status.textContent = saved ? '' : 'Your theme changed, but rede couldn\'t save it on this device.';
  });
  form.addEventListener('submit', event => { event.preventDefault(); close(); });
  dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
  window.addEventListener('rede-theme-changed', () => refresh(true));
  refresh();
})();

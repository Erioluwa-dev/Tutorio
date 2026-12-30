(() => {
  const choices = ['system', 'snow', 'night', 'parchment', 'summit'];
  const key = 'rede.theme.v1';
  const media = window.matchMedia('(prefers-color-scheme: dark)');
  const valid = value => choices.includes(value) ? value : 'snow';
  let preference;
  try { preference = valid(localStorage.getItem(key)); } catch (_) { preference = 'snow'; }
  let theme;
  let nativeUpdate = Promise.resolve();
  function apply(notify) {
    theme = preference === 'system' ? (media.matches ? 'night' : 'snow') : preference;
    document.documentElement.dataset.theme = theme;
    if (window === window.top && window.__TAURI__?.core?.invoke) {
      const choice = {preference, theme};
      nativeUpdate = nativeUpdate
        .then(() => window.__TAURI__.core.invoke('rede_set_theme', choice))
        .catch(() => {});
    }
    if (notify) window.dispatchEvent(new CustomEvent('rede-theme-changed', {detail: {preference, theme}}));
  }
  window.redeTheme = {
    choices,
    preference: () => preference,
    current: () => theme,
    set(value) {
      const next = valid(value);
      const changed = next !== preference;
      preference = next;
      apply(changed);
      try { localStorage.setItem(key, preference); return true; } catch (_) { return false; }
    }
  };
  const systemChanged = () => { if (preference === 'system') apply(true); };
  if (media.addEventListener) media.addEventListener('change', systemChanged);
  else if (media.addListener) media.addListener(systemChanged);
  window.addEventListener('storage', event => {
    if (event.key !== key && event.key !== null) return;
    if (event.storageArea && event.storageArea !== localStorage) return;
    const next = valid(event.newValue);
    if (next !== preference) { preference = next; apply(true); }
  });
  apply(false);
})();

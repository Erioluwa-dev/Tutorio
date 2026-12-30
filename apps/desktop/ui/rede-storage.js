(() => {
  'use strict';
  const native = window.__TAURI__;
  const invoke = native?.core?.invoke;
  const previewKey = 'rede.preview.v1';
  const studyPrefix = 'rede.study.v1.';
  const examples = new Set(['trees', 'linked', 'stack', 'series', 'parts', 'process']);
  const copy = (value) => JSON.parse(JSON.stringify(value));
  let root = null;
  let revision = 0;
  let opening, active, timer;
  let ready = false;
  let closing = false;
  let paused = false;
  let rootDirty = false;
  let rootVersion = 0;
  let draftVersion = 0;
  const studies = new Map();
  const dirty = new Set();
  const drafts = new Map();

  function legacySnapshot() {
    // Recovery copies stay untouched. Only the native importer parses the legacy JSON.
    const entries = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key?.startsWith(studyPrefix)) continue;
      const id = key.slice(studyPrefix.length);
      if (id && !examples.has(id)) entries.push([id, localStorage.getItem(key)]);
    }
    return { root: localStorage.getItem('rede.desktop.v1'), studies: Object.fromEntries(entries) };
  }

  function exportRecovery(snapshot) {
    const data = snapshot || { revision, root, studies: Object.fromEntries(studies), drafts: Object.fromEntries([...drafts].map(([id, draft]) => [id, draft.text])) };
    const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
    const link = document.createElement('a');
    link.download = 'rede-recovery-' + Date.now() + '.json';
    link.href = URL.createObjectURL(blob);
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
  }

  function report(error, snapshot) {
    const status = window.document?.getElementById('storage-status');
    if (!status) return;
    const message = document.createElement('span');
    const reason = String(error?.message || error);
    const conflict = /conflict|changed elsewhere|stale revision/i.test(reason);
    const title = !ready
      ? 'Could not open the workspace.'
      : conflict
        ? 'Another window changed the workspace. Your edits have not been saved.'
        : 'Could not save your edits. Keep this window open.';
    message.textContent = title + ' ' + reason;
    status.replaceChildren(message);
    const add = (label, action) => {
      const button = document.createElement('button');
      button.textContent = label;
      button.onclick = action;
      status.append(button);
    };
    if (ready && !conflict) add('Retry save', () => flush().catch(() => {}));
    if (ready || snapshot) add('Export recovery copy', () => exportRecovery(snapshot));
    if (!ready) add('Reload', () => window.location.reload());
    if (conflict)
      add('Reload', () => {
        // WebViews may disable window.confirm. Require an explicit choice here instead.
        message.textContent = 'Discard your unsaved edits and reopen the saved workspace?';
        status.replaceChildren(message);
        add('Cancel', () => report(error));
        add('Export recovery copy', () => exportRecovery());
        add('Discard and reload', () => window.location.reload());
      });
    status.hidden = false;
  }

  async function close() {
    if (closing) return;
    closing = true;
    try {
      if ((await window.redePrepareClose?.()) === false) return;
      await flush();
      await invoke('close_window');
    } catch (error) {
      if (!paused) report(error);
    } finally {
      closing = false;
    }
  }

  async function initialize() {
    let legacy;
    try {
      if (!native) {
        root = JSON.parse(localStorage.getItem(previewKey));
      } else {
        let data = await invoke('rede_workspace_open', { legacy: null });
        if (data.imported === false) {
          legacy = legacySnapshot();
          data = await invoke('rede_workspace_open', { legacy });
        }
        if (!data.imported || !Number.isSafeInteger(data.revision)) throw Error('Incomplete workspace response.');
        revision = data.revision;
        root = data.root;
        for (const [id, value] of Object.entries(data.studies)) studies.set(id, value);
        if (native.event?.listen) {
          await native.event.listen('tutorio:close-requested', close);
          await invoke('enable_close_confirmation');
        }
      }
      ready = true;
      return copy(root);
    } catch (error) {
      report(error, legacy);
      throw error;
    }
  }

  function schedule() {
    if (!ready) throw Error('Workspace must be opened first.');
    if (paused || active || timer !== undefined) return;
    timer = setTimeout(() => {
      void flush().catch(() => {});
    }, 100);
  }

  async function drain() {
    // Defer one tick so flush() installs the shared promise even for an empty queue.
    await Promise.resolve();
    try {
      while (rootDirty || dirty.size || drafts.size) {
        const savedVersion = rootVersion;
        const savedRoot = rootDirty ? copy(root) : null;
        const changed = Object.fromEntries(Array.from(dirty, (id) => [id, studies.get(id)]));
        const draftChanges = new Map(drafts);
        const result = await invoke('rede_workspace_save', {
          revision,
          root: savedRoot,
          studies: changed,
          ...(draftChanges.size && { drafts: Object.fromEntries([...draftChanges].map(([id, draft]) => [id, draft.text])) }),
        });
        if (!Number.isSafeInteger(result.revision) || result.revision <= revision)
          throw Error('Invalid save revision.');
        revision = result.revision;
        if (rootVersion === savedVersion) rootDirty = false;
        for (const [id, value] of Object.entries(changed)) {
          if (studies.get(id) === value) dirty.delete(id);
        }
        for (const [id, draft] of draftChanges) {
          if (drafts.get(id)?.version === draft.version) drafts.delete(id);
        }
      }
      paused = false;
      const status = window.document?.getElementById('storage-status');
      if (status) status.hidden = true;
    } catch (error) {
      paused = true;
      report(error);
      throw error;
    } finally {
      active = undefined;
    }
  }

  async function flush() {
    if (!native) {
      clearTimeout(timer);
      timer = undefined;
      try {
        if (rootDirty) {
          localStorage.setItem(previewKey, JSON.stringify(root));
          rootDirty = false;
        }
        paused = false;
      } catch (error) {
        paused = true;
        report(error);
        throw error;
      }
      return;
    }
    clearTimeout(timer);
    timer = undefined;
    return (active ??= drain());
  }

  if (!native) {
    const savePreview = () => { void flush().catch(() => {}); };
    window.addEventListener('pagehide', savePreview);
    window.addEventListener('beforeunload', savePreview);
  }

  window.redeStorage = {
    open: () => (opening ??= initialize()),
    getStudy(id) {
      if (!native) return JSON.parse(localStorage.getItem(studyPrefix + id));
      return copy(studies.get(id) ?? null);
    },
    setStudy(id, value) {
      if (!native) return localStorage.setItem(studyPrefix + id, JSON.stringify(value));
      schedule();
      studies.set(id, copy(value));
      dirty.add(id);
    },
    setRoot(value) {
      schedule();
      root = value;
      rootVersion++;
      rootDirty = true;
    },
    setDraft(id, text) {
      if (!ready) throw Error('Workspace must be opened first.');
      if (!native) {
        const thread = root?.threads?.find((item) => item.id === id);
        if (thread) thread.draft = text;
        rootDirty = true;
        rootVersion++;
        schedule();
        return;
      }
      drafts.set(id, { text, version: ++draftVersion });
      schedule();
    },
    flush,
  };
})();

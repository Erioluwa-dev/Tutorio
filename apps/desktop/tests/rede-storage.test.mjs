import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../ui/rede-storage.js', import.meta.url), 'utf8');
const workspace = { revision: 1, imported: true, root: { threads: [] }, studies: { t: { notes: ['a'] } } };
const plain = (obj) => JSON.parse(JSON.stringify(obj));
function setup({
  preview = false,
  legacy = {},
  open = () => workspace,
  storageError,
  save = ({ revision }) => ({ revision: revision + 1 }),
} = {}) {
  const values = new Map(Object.entries(legacy));
  const calls = [];
  const listeners = {};
  const downloads = [];
  const timers = new Map();
  let tick = 0;
  let reads = 0;
  const localStorage = {
    get length() {
      reads++;
      return values.size;
    },
    key(i) {
      return [...values.keys()][i];
    },
    getItem(k) {
      reads++;
      return values.get(k) ?? null;
    },
    setItem(k, v) {
      if (storageError) throw storageError;
      values.set(k, v);
    },
  };
  const status = {
    hidden: true,
    replaceChildren(message) {
      this.message = message.textContent;
      this.buttons = {};
    },
    append(button) {
      this.buttons[button.textContent] = button.onclick;
    },
  };
  const document = {
    getElementById: () => status,
    createElement: () => ({
      click() {
        downloads.push(this.href);
      },
    }),
  };
  const window = { document, addEventListener(name, cb) { listeners[name] = cb; } };
  if (!preview)
    window.__TAURI__ = {
      event: {
        async listen(name, cb) {
          listeners[name] = cb;
        },
      },
      core: {
        async invoke(name, args = {}) {
          calls.push({ name, ...plain(args) });
          if (name === 'rede_workspace_open') return plain(await open(args));
          if (name === 'rede_workspace_save') return save(args);
          assert(['enable_close_confirmation', 'close_window'].includes(name));
        },
      },
    };
  runInNewContext(source, {
    window,
    document,
    localStorage,
    Blob,
    URL: { createObjectURL: (blob) => blob, revokeObjectURL() {} },
    setTimeout(cb) {
      timers.set(++tick, cb);
      return tick;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
  });
  return {
    storage: window.redeStorage,
    window: Object.assign(window, { dispatchUnload: () => listeners.pagehide() }),
    values,
    downloads,
    status,
    calls,
    reads: () => reads,
    writes: () => calls.filter((c) => c.name === 'rede_workspace_save'),
    close: () => listeners['tutorio:close-requested'](),
    async fire() {
      for (const cb of timers.values()) cb();
      timers.clear();
      await new Promise((resolve) => setImmediate(resolve));
    },
  };
}

test('browser preview uses its own keys and supports immediate reload', async () => {
  const f = setup({ preview: true, legacy: { 'rede.desktop.v1': 'private' } });
  assert.equal(await f.storage.open(), null);
  f.storage.setRoot({ draft: 'preview' });
  f.storage.setStudy('trees', { cards: [1] });
  f.window && await f.storage.flush();
  assert.equal(f.values.get('rede.preview.v1'), '{"draft":"preview"}');
  assert.equal(f.values.get('rede.desktop.v1'), 'private');
  assert.equal(f.storage.getStudy('trees').cards[0], 1);
  assert.equal(f.calls.length, 0);
});

test('first open migrates raw data once and leaves originals untouched', async () => {
  const legacy = {
    'rede.desktop.v1': '{"threads":[]}',
    'rede.preview.v1': 'ignored',
    'rede.study.v1.t': '{"notes":["a"]}',
    'rede.study.v1.trees': 'sample',
    'rede.study.v1.process': 'sample',
    'other.app': 'private',
  };
  const f = setup({ legacy, open: ({ legacy }) => (legacy ? workspace : { imported: false }) });
  await Promise.all([f.storage.open(), f.storage.open()]);
  assert.deepEqual(f.calls, [
    { name: 'rede_workspace_open', legacy: null },
    {
      name: 'rede_workspace_open',
      legacy: { root: legacy['rede.desktop.v1'], studies: { t: legacy['rede.study.v1.t'] } },
    },
    { name: 'enable_close_confirmation' },
  ]);
  assert.deepEqual(Object.fromEntries(f.values), legacy);
});

test('failed import offers raw recovery and never writes an empty replacement', async () => {
  const f = setup({
    legacy: { 'rede.desktop.v1': 'invalid{' },
    open: ({ legacy }) => {
      if (legacy) throw Error('Malformed JSON');
      return { imported: false };
    },
  });
  await assert.rejects(f.storage.open(), /Malformed JSON/);
  assert.equal(f.status.hidden, false);
  f.status.buttons['Export recovery copy']();
  assert.equal(JSON.parse(await f.downloads[0].text()).root, 'invalid{');
  assert.throws(() => f.storage.setRoot({ threads: [] }), /opened first/);
  assert.equal(f.writes().length, 0);
  assert.equal(f.values.get('rede.desktop.v1'), 'invalid{');
});

test('desktop coalesces root changes until the save and keeps study snapshots', async () => {
  const f = setup();
  const root = await f.storage.open();
  assert.equal(f.reads(), 0);
  const study = f.storage.getStudy('t');
  study.notes.push('b');
  assert.equal(f.storage.getStudy('t').notes.length, 1);
  f.storage.setStudy('t', study);
  study.notes.push('unsubmitted');
  f.storage.setRoot(root);
  root.draft = 'latest';
  f.storage.setRoot(root);
  assert.equal(f.writes().length, 0);
  await f.fire();
  assert.deepEqual(f.writes(), [
    {
      name: 'rede_workspace_save',
      revision: 1,
      root: { threads: [], draft: 'latest' },
      studies: { t: { notes: ['a', 'b'] } },
    },
  ]);
  assert.equal(f.values.size, 0);
});

test('closing drains edits made during an in-flight save without double-closing', async () => {
  const pending = Promise.withResolvers();
  const f = setup({ save: ({ revision }) => (revision === 1 ? pending.promise : { revision: revision + 1 }) });
  await f.storage.open();
  f.window.redePrepareClose = () => false;
  await f.close();
  assert.equal(f.calls.at(-1).name, 'enable_close_confirmation');
  f.window.redePrepareClose = () => true;
  f.storage.setStudy('t', { notes: [1] });
  const first = f.storage.flush();
  await f.fire();
  const closing = f.close();
  await f.close();
  f.storage.setStudy('t', { notes: [2] });
  f.storage.setStudy('b', { notes: [3] });
  await f.fire();
  assert.equal(f.writes().length, 1);
  pending.resolve({ revision: 2 });
  await Promise.all([first, closing]);
  assert.deepEqual(f.writes()[1], {
    name: 'rede_workspace_save',
    revision: 2,
    root: null,
    studies: { t: { notes: [2] }, b: { notes: [3] } },
  });
  assert.equal(f.calls.at(-1).name, 'close_window');
  assert.equal(f.calls.filter((c) => c.name === 'close_window').length, 1);
});

test('a failed save pauses autosave, preserves edits, and retries the latest snapshot', async () => {
  let failed = true;
  const f = setup({
    save() {
      if (failed) throw Error('Storage full');
      return { revision: 2 };
    },
  });
  await f.storage.open();
  f.storage.setStudy('t', { notes: [1] });
  await f.fire();
  assert.match(f.status.message, /Storage full/);
  f.storage.setRoot({ threads: [] });
  f.storage.setStudy('t', { notes: [2] });
  await f.fire();
  assert.equal(f.writes().length, 1);
  failed = false;
  await f.status.buttons['Retry save']();
  assert.equal(f.status.hidden, true);
  assert.deepEqual(f.writes()[1], {
    name: 'rede_workspace_save',
    revision: 1,
    root: { threads: [] },
    studies: { t: { notes: [2] } },
  });
});

test('revision conflict blocks close and exports current edits without overwriting newer SQLite data', async () => {
  const f = setup({
    save() {
      throw Error('Workspace conflict. Reopen before saving.');
    },
  });
  await f.storage.open();
  f.storage.setRoot({ draft: 'typed' });
  await f.close();
  assert.equal(f.status.hidden, false);
  assert.equal(f.calls.at(-1).name, 'rede_workspace_save');
  assert.equal(f.calls.filter((c) => c.name === 'rede_workspace_open').length, 1);
  f.status.buttons['Export recovery copy']();
  assert.equal(JSON.parse(await f.downloads[0].text()).root.draft, 'typed');
  assert.equal(f.values.size, 0);
});

test('discard after a revision conflict requires a separate confirmation', async () => {
  const f = setup({
    save() {
      throw Error('Workspace conflict. Reopen before saving.');
    },
  });
  let reloaded = false;
  f.window.location = {
    reload() {
      reloaded = true;
    },
  };
  await f.storage.open();
  f.storage.setRoot({ draft: 'do not lose' });
  await assert.rejects(f.storage.flush(), /Workspace conflict/);
  f.status.buttons.Reload();
  assert.equal(reloaded, false);
  f.status.buttons.Cancel();
  assert.equal(reloaded, false);
  f.status.buttons.Reload();
  f.status.buttons['Discard and reload']();
  assert.equal(reloaded, true);
});


test('root edits during a save are sent in the next pass', async () => {
  const pending = Promise.withResolvers();
  const f = setup({ save: ({ revision }) => revision === 1 ? pending.promise : { revision: revision + 1 } });
  const root = await f.storage.open();
  root.draft = 'first';
  f.storage.setRoot(root);
  const saving = f.storage.flush();
  await f.fire();
  root.draft = 'second';
  f.storage.setRoot(root);
  pending.resolve({ revision: 2 });
  await saving;
  assert.deepEqual(f.writes().map((call) => call.root.draft), ['first', 'second']);
});

test('preview saves the latest root when the page unloads', async () => {
  const f = setup({ preview: true });
  await f.storage.open();
  const root = { draft: 'first' };
  f.storage.setRoot(root);
  root.draft = 'last';
  f.storage.setRoot(root);
  f.window.dispatchUnload();
  assert.equal(JSON.parse(f.values.get('rede.preview.v1')).draft, 'last');
});

test('draft keystrokes coalesce without sending the workspace root', async () => {
  const f = setup();
  await f.storage.open();
  for (let i = 0; i < 50; i++) f.storage.setDraft('t', `text ${i}`);
  await f.fire();
  assert.equal(f.writes().length, 1);
  assert.equal(f.writes()[0].root, null);
  assert.deepEqual(f.writes()[0].drafts, { t: 'text 49' });
});

test('draft edits made during an in-flight save are sent on the next pass', async () => {
  const pending = Promise.withResolvers();
  const f = setup({ save: ({ revision }) => revision === 1 ? pending.promise : { revision: revision + 1 } });
  await f.storage.open();
  f.storage.setDraft('t', 'first');
  const saving = f.storage.flush();
  await f.fire();
  f.storage.setDraft('t', 'second');
  pending.resolve({ revision: 2 });
  await saving;
  assert.deepEqual(f.writes().map((call) => call.drafts), [{ t: 'first' }, { t: 'second' }]);
});

test('failed draft saves stay queued for Retry save', async () => {
  let failed = true;
  const f = setup({ save: () => { if (failed) throw Error('Storage full'); return { revision: 2 }; } });
  await f.storage.open();
  f.storage.setDraft('t', 'retry me');
  await f.fire();
  assert.match(f.status.message, /Storage full/);
  failed = false;
  await f.status.buttons['Retry save']();
  assert.deepEqual(f.writes().map((call) => call.drafts), [{ t: 'retry me' }, { t: 'retry me' }]);
});

test('a later clear replaces queued draft text', async () => {
  const f = setup();
  await f.storage.open();
  f.storage.setDraft('t', 'old text');
  f.storage.setDraft('t', '');
  await f.fire();
  assert.deepEqual(f.writes()[0].drafts, { t: '' });
});

test('root and draft changes share one save', async () => {
  const f = setup();
  const root = await f.storage.open();
  root.changed = true;
  f.storage.setRoot(root);
  f.storage.setDraft('t', 'question');
  await f.fire();
  assert.equal(f.writes().length, 1);
  assert.equal(f.writes()[0].root.changed, true);
  assert.deepEqual(f.writes()[0].drafts, { t: 'question' });
});

test('recovery export contains the newest pending draft', async () => {
  const f = setup({ save: () => { throw Error('Workspace conflict. Reopen before saving.'); } });
  await f.storage.open();
  f.storage.setDraft('t', 'first');
  f.storage.setDraft('t', 'newest');
  await assert.rejects(f.storage.flush(), /Workspace conflict/);
  f.status.buttons['Export recovery copy']();
  assert.deepEqual(JSON.parse(await f.downloads[0].text()).drafts, { t: 'newest' });
});

test('a full browser store in the preview tells the student their edits are not saved', async () => {
  const f = setup({ preview: true, storageError: Error('QuotaExceededError') });
  await f.storage.open();
  f.storage.setDraft('t', 'typed');
  await assert.rejects(f.storage.flush(), /QuotaExceededError/);
  assert.match(f.status.message, /Could not save your edits\. Keep this window open\./);
});

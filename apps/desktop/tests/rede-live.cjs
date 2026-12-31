const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const path = require('node:path');

const db = {
  revision: 0, held: new Map(), pending: true,
  root: { current: 'a', courses: [{ id: 'cs', title: 'Systems' }], timings: {}, jobs: [], threads: ['a', 'b', 'c', 'd'].map((id) => ({
    id, title: `Chat ${id}`, course: id === 'd' ? 'cs' : '', sourceChoice: id === 'd', draft: '', mode: 'Chat', depthMode: 'auto',
    agent: 'Codex', model: 'Auto', effort: 'Auto', messages: [{ role: 'assistant', agent: 'Codex', text: id === 'a' ? 'Earlier message ' + 'word '.repeat(10000) : 'Earlier message' }],
  })) },
};
function bridge(name, args = {}) {
  if (name === 'rede_workspace_open') return { revision: db.revision, imported: true, root: db.root, studies: {} };
  if (name === 'rede_workspace_save') { if (args.root) db.root = JSON.parse(JSON.stringify(args.root)); return { revision: ++db.revision }; }
  if (name === 'list_courses') return [{ id: 'cs', title: 'Systems' }];
  if (name === 'council_view') return { lead: 'codex', checker: 'codex', agents: [
    { id: 'claude', mode: 'automatic' }, { id: 'codex', mode: db.pending ? 'pending' : 'automatic', pending: db.pending },
  ] };
  if (name === 'rede_agent_models') return [];
  if (name === 'rede_sources') return [{ id: 'source', title: 'Source', enabled: true }];
  if (name === 'rede_retrieve') return { passages: [{ sourceId: 'source', revision: 1, position: 0, title: 'Source', text: 'Passage' }] };
  if (name === 'rede_depth_evidence') return [];
  if (name === 'rede_chat' || name === 'rede_cited_chat') return new Promise((resolve, reject) => db.held.set(args.requestId, { resolve, reject, name }));
  if (name === 'rede_cancel') { db.held.get(args.requestId)?.reject(Error('Request cancelled.')); return true; }
  if (['disable_close_confirmation', 'enable_close_confirmation', 'log_ui_event'].includes(name)) return;
  throw Error(`Unexpected command ${name}`);
}
(async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      return url.origin === 'https://rede.test' ? route.fulfill({ path: path.join(__dirname, '../ui', url.pathname) }) : route.abort();
    });
    await page.exposeFunction('bridge', bridge);
    await page.addInitScript(() => {
      const listeners = {};
      window.emitRede = (name, payload) => listeners[name]?.({ payload });
      window.__TAURI__ = { core: { invoke: (name, args) => window.bridge(name, args) }, event: { listen: async (name, fn) => { listeners[name] = fn; return () => {}; } } };
    });
    await page.goto('https://rede.test/rede.html');
    await page.waitForSelector('#shell:not([inert])');
    assert.match(await page.getAttribute('#agent-trigger', 'title'), /Codex/);
    db.pending = false;
    await page.evaluate(() => window.emitRede('rede:agents-changed', {}));
    const send = async (id) => {
      await page.click(`[data-thread="${id}"]`);
      await page.fill('#question', `Question ${id}`);
      const before = new Set(db.held.keys());
      await page.click('#send');
      for (let n = 0; n < 100 && db.held.size === before.size; n++) await page.waitForTimeout(20);
      const request = [...db.held.keys()].find((key) => !before.has(key));
      assert.ok(request);
      return request;
    };
    const emit = (id, seq, kind, more = {}, attempt = 1) => page.evaluate((event) => window.emitRede('rede:turn', event), { requestId: id, attempt, seq, kind, ...more });
    const a = await send('a');
    assert.equal(await page.locator('#job [role=status]').getAttribute('aria-live'), 'polite');
    await page.evaluate(() => { window.earlier = document.querySelector('#messages .answer'); });
    await page.evaluate(() => { document.getElementById('feed').scrollTop = 0; });
    await emit(a, 1, 'delta', { text: 'First words' });
    await page.waitForFunction(() => document.querySelector('.live-answer')?.textContent === 'First words');
    assert.equal(await page.evaluate(() => window.earlier === document.querySelector('#messages .answer')), true);
    assert.equal(await page.evaluate(() => document.getElementById('feed').scrollTop), 0);
    assert.equal(JSON.stringify(db.root).includes('First words'), false);
    await page.evaluate(() => { window.statusChanges = 0; new MutationObserver(() => window.statusChanges++).observe(document.querySelector('#job [role=status]'), {childList:true, characterData:true, subtree:true}); });
    await emit(a, 2, 'delta', { text: ' more' });
    await page.waitForFunction(() => document.querySelector('.live-answer')?.textContent === 'First words more');
    assert.equal(await page.evaluate(() => window.statusChanges), 0);
    const b = await send('b');
    await emit(b, 1, 'delta', { text: 'Second chat' });
    const c = await send('c');
    await emit(c, 1, 'delta', { text: 'Third chat' });
    await page.click('[data-thread="a"]');
    assert.equal(await page.locator('.live-answer').textContent(), 'First words more');
    await emit(a, 3, 'reset');
    await page.waitForFunction(() => document.querySelector('.live-answer')?.textContent === '');
    await emit(a, 4, 'delta', { text: 'Fresh' });
    await page.waitForFunction(() => document.querySelector('.live-answer')?.textContent === 'Fresh');
    await page.evaluate(() => { window.earlier = document.querySelector('#messages .answer'); });
    db.held.get(a).resolve('Different final answer');
    await page.waitForSelector('text=Different final answer');
    assert.equal(await page.evaluate(() => window.earlier === document.querySelector('#messages .answer')), true);
    await page.click('[data-thread="b"]');
    await emit(b, 3, 'delta', { text: 'gap' });
    await page.waitForFunction(() => document.querySelector('.live-answer')?.textContent === '');
    db.held.get(b).reject(Error('Failed halfway'));
    await page.waitForSelector('text=Failed halfway');
    await page.click('[data-thread="c"]');
    await page.locator('#job button').focus();
    await page.keyboard.press('Enter');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'question');
    await page.waitForSelector('text=Request cancelled.');
    await emit(c, 2, 'delta', { text: 'late' });
    assert.equal(await page.locator('.live-answer').count(), 0);
    await page.click('[data-thread="d"]');
    await page.fill('#question', 'Use my sources');
    await page.click('#send');
    await page.click('#rd-review-send');
    for (let n = 0; n < 100 && ![...db.held.values()].some((value) => value.name === 'rede_cited_chat'); n++) await page.waitForTimeout(20);
    const cited = [...db.held.entries()].find(([, value]) => value.name === 'rede_cited_chat');
    assert.ok(cited);
    await emit(cited[0], 1, 'tool', { name: 'mcp__rede__search_course_sources', state: 'running' });
    await page.waitForSelector('text=Searching your course sources…');
    await emit(cited[0], 2, 'delta', { text: 'must stay hidden' });
    await page.waitForTimeout(50);
    assert.equal(await page.locator('.live-answer').textContent(), '');
    cited[1].resolve({ text: 'Checked final answer', citations: [] });
    await page.waitForSelector('text=Checked final answer');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
})().catch((error) => { console.error(error); process.exitCode = 1; });

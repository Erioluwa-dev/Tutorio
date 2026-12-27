// From apps/desktop, run node tests/rede-courses.cjs with Playwright and Chromium installed.
// Only the top frame receives a mocked Tauri bridge. The workbench must reuse it.
const { chromium } = require('playwright'),
  assert = require('node:assert/strict'),
  path = require('node:path');
(async () => {
  const browser = await chromium.launch();
  try {
    const p = await browser.newPage({ viewport: { width: 1140, height: 760 } });
    p.setDefaultTimeout(4500);
    const errors = [];
    p.on('pageerror', (e) => errors.push(String(e)));
    await p.route('**/*', (route) => {
      const file = new URL(route.request().url());
      if (file.origin !== 'https://rede.test') return route.abort();
      return route.fulfill({ path: path.join(__dirname, '../ui', file.pathname) });
    });
    await p.addInitScript(() => {
      if (window.parent !== window) return;
      window.calls = [];
      window.__TAURI__ = {
        event: {
          async listen(name, cb) {
            window.calls.push({ name });
            if (name === 'tutorio:close-requested') window.tryClose = cb;
            return () => {};
          },
        },
        core: {
          invoke: async (name, args) => {
            window.calls.push({ name, args });
            if (name === 'list_courses')
              return [{ id: 'trees', title: 'Algorithms', updatedAt: '2026-03-17', hasDraft: false }];
            if (name === 'rede_workspace_open') return { revision: 1, imported: true, root: null, studies: {} };
            if (name === 'rede_workspace_save') {
              if (window.failSave) throw Error('Storage unavailable');
              return { revision: args.revision + 1 };
            }
            if (name === 'council_view')
              return {
                lead: 'codex',
                checker: 'codex',
                agents: [{ id: 'codex', mode: 'automatic' }],
                approvals: [],
              };
            if (name === 'rede_codex_models') return ['test-model'];
            if (name === 'load_draft') return { content: 'Draft to edit' };
            if (name === 'save_draft') return { updatedAt: '2026-04-04' };
            if (name === 'study_today' || name === 'today_reminders' || name === 'council_pending') return [];
            if (name === 'chat_view') return { messages: [], notice: null };
            if (name === 'study_view') throw Error('Study fixture');
          },
        },
      };
    });
    await p.goto('https://rede.test/rede.html');
    await p.waitForSelector('#shell:not([inert])');
    const open = (pane, id = 'trees') => p.evaluate(([id, pane]) => window.redeCourseOpen(id, pane), [id, pane]);
    assert.equal(await p.locator('#course-frame').count(), 0);
    await p.evaluate(() => {
      window.failSave = true;
    });
    await p.fill('#question', 'Unsent message');
    assert.equal(await open('draft'), false);
    assert(await p.isVisible('#storage-status'));
    assert.equal(await p.locator('#course-frame').count(), 0);
    await p.evaluate(() => {
      window.failSave = false;
    });
    assert(await open('draft'));
    assert.equal(await p.isVisible('#storage-status'), false);
    const frame = p.frameLocator('#course-frame');
    const draft = frame.locator('#draft-content');
    await draft.fill('Important work');
    await frame.locator('#course-exit').click();
    await frame.locator('#keep-editing').click();
    assert(await p.isVisible('#course-workbench'));
    assert.equal(await draft.inputValue(), 'Important work');
    await p.evaluate(() => {
      void window.tryClose();
    });
    await frame.locator('#keep-editing').click();
    assert.equal(await p.evaluate(() => window.calls.some((c) => c.name === 'close_window')), false);
    await frame.locator('#course-exit').click();
    await frame.locator('#save-and-continue').click();
    await p.waitForSelector('#course-workbench', { state: 'hidden' });
    assert.equal(
      await p.evaluate(() => window.calls.find((c) => c.name === 'save_draft').args.content),
      'Important work',
    );
    await open('today', '');
    await frame.locator('#today-view').waitFor();
    await frame.locator('body').evaluate((body) => (body.dataset.reuse = 'same-frame'));

    await frame.locator('#course-switch').selectOption('trees');
    await frame.locator('#chat-view').waitFor();

    await frame.locator('#tab-assessments').click();
    await frame.locator('#pane-assessments').waitFor();
    await frame.locator('#tab-readiness').click();
    await frame.locator('#pane-readiness').waitFor();
    await frame.locator('#nav-council').click();
    await frame.locator('#council-view').waitFor();
    await frame.locator('#nav-chat').click();
    await frame.locator('#chat-view').waitFor();
    await frame.locator('#nav-create').click();
    await frame.locator('#create-dialog').waitFor();
    await frame.locator('#cancel-create').click();
    await frame.locator('#course-exit').click();
    await p.waitForSelector('#course-workbench', { state: 'hidden' });
    assert.equal(await p.locator('#course-frame').count(), 1);
    assert.equal(
      await p.evaluate(() => window.calls.filter((c) => c.name === 'tutorio:close-requested').length),
      1,
    );
    assert.equal(await p.inputValue('#question'), 'Unsent message');
    assert(await open('study'));
    await frame.locator('#pane-study').waitFor();
    assert.equal(await frame.locator('body').getAttribute('data-reuse'), 'same-frame');
    await frame.locator('#course-exit').click();
    await p.waitForSelector('#course-workbench', { state: 'hidden' });
    await p.goto('https://rede.test/index.html#trees');
    await p.waitForSelector('#tab-chat');
    assert(await p.isVisible('.sidebar'));
    assert.equal(await p.isVisible('#course-nav'), false);
    assert.deepEqual(errors, []);
    console.log('Course checks passed');
  } finally {
    await browser.close();
  }
})();

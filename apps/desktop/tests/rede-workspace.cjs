// Run with Playwright and its Chromium browser installed. All routes stay in memory.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const path = require('node:path');
const url = 'https://rede.test/rede.html';

async function exercise(browser, native) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.setDefaultTimeout(5000);
  await page.route('**/*', (route) => {
    const file = new URL(route.request().url());
    if (file.origin !== 'https://rede.test') return route.abort();
    return route.fulfill({
      path: path.join(__dirname, file.pathname.startsWith('/retrieval.') ? '../preview' : '../ui', file.pathname),
    });
  });
  const db = { revision: 0, imported: false, root: null, studies: {} };
  await page.exposeFunction('workspace', (name, args) => {
    if (name === 'rede_workspace_open') {
      if (args.legacy && !db.imported) {
        db.root = JSON.parse(args.legacy.root);
        db.imported = true;
        db.revision++;
      }
      return db;
    }
    assert.equal(args.revision, db.revision);
    if (args.root) db.root = args.root;
    Object.assign(db.studies, args.studies);
    return { revision: ++db.revision };
  });
  if (native)
    await page.addInitScript(() => {
      window.calls = [];
      if (!sessionStorage.seeded) {
        sessionStorage.seeded = '1';
        localStorage.setItem(
          'rede.desktop.v1',
          JSON.stringify({
            threads: [
              {
                id: 'old',
                title: 'Imported chat',
                course: '',
                draft: '',
                messages: [],
                agent: 'Codex',
                model: 'Auto',
                effort: 'Auto',
              },
            ],
            current: 'old',
          }),
        );
      }
      window.__TAURI__ = {
        core: {
          invoke: async (name, args) => {
            window.calls.push({ name, args });
            if (name.startsWith('rede_workspace_')) return window.workspace(name, args);
            if (name === 'rede_recent_runs') return [];
            if (name === 'rede_conversation_search')
              return [{ courseId: 'test', snippet: 'Earlier course discussion' }];
            if (name === 'rede_depth_evidence') {
              if (args.courseId !== 'test') throw Error('wrong course');
              return [{ id: 'rec', title: 'Recursion', mastery: 'PROFICIENT', transferCorrect: true }];
            }
            if (name === 'rede_sources') return [];
            if (name === 'list_courses') return [{ id: 'test', title: 'Systems' }];
            if (name === 'council_view')
              return { lead: 'codex', checker: 'codex', agents: [{ id: 'codex', mode: 'automatic' }] };
            if (name === 'rede_agent_models') {
              if (args.agent !== 'codex') return [];
              return window.refreshed ? ['test-model', 'new-model'] : ['test-model'];
            }
            if (name === 'rede_chat' && args.prompt.includes('Create up to five flashcards'))
              return JSON.stringify([
                ['Which animal barks?', 'Dog'],
                ['Which animal purrs?', 'Cat'],
              ]);
            if (name === 'rede_chat') return 'An answer from the test bridge';
            if (!['disable_close_confirmation', 'council_action'].includes(name)) throw Error(name);
          },
        },
      };
    });
  await page.goto(url);
  await page.waitForSelector('#choices select');
  if (native) {
    assert.equal(await page.innerText('#crumb'), 'Imported chat');
    await page.evaluate(() => localStorage.clear());
    await page.click('#settings');
    await page.click('#modal .primary');
    await page.click('#agent-trigger');
    assert.equal(await page.locator('#agent-list button').count(), 1);
    assert.equal(await page.innerText('#agent-trigger'), '');
    assert.equal(await page.inputValue('#chat-role'), 'Chat');
    await page.click('#agent-model');
    await page.fill('#model-query', 'missing');
    assert.equal(await page.isVisible('#model-empty'), true);
    await page.fill('#model-query', 'TEST');
    await page.keyboard.press('Enter');
    await page.click('#agent-model');
    await page.evaluate(() => { window.refreshed = true; });
    await page.click('#agent-model-refresh');
    await page.waitForFunction(() => document.querySelectorAll('#model-list [role=option]').length === 3);
    assert.equal(await page.getAttribute('[data-model="test-model"]', 'aria-selected'), 'true');
    await page.keyboard.press('Escape');
    assert.equal(await page.innerText('#agent-model span'), 'test-model');
    await page.locator('#agent-effort button').getByText('High').click();
    await page.keyboard.press('Escape');
    await page.fill('#question', 'Help me study');
    await page.click('#send');
    await page.waitForSelector('.answer');
    const calls = await page.evaluate(() => window.calls);
    assert.deepEqual(calls.find((c) => c.name === 'council_action').args.action, {
      type: 'configure',
      lead: 'codex',
      checker: 'codex',
    });
    const { requestId, threadId, includeProposals, ...params } = calls.find((c) => c.name === 'rede_chat').args;
    assert.ok(requestId);
    assert.ok(threadId);
    assert.equal(includeProposals, true);
    assert.deepEqual(params, {
      prompt: 'Help me study',
      history: [],
      agent: 'codex',
      model: 'test-model',
      effort: 'high',
    });
    await page.click('[data-note]');
    await page.click('.rns-dialog [data-action=original]');
    assert.match(await page.innerText('#document'), /answer from the test bridge/);
    await page.click('[data-deck]');
    await page.waitForSelector('[data-study=flip]');
    assert.match(await page.innerText('#document'), /Which animal barks/);
    await page.click('[data-folder=test]');
    await page.click('[data-new=test]');
    assert.match(await page.innerText('#crumb'), /Systems/);
    await page.selectOption('#chat-role', 'Tutor');
    await page.fill('#question', 'Teach recursion');
    await page.click('#send');
    await page.waitForSelector('.answer');
    const tutor = await page.evaluate(() => window.calls.filter((c) => c.name === 'rede_chat').at(-1).args);
    assert.match(tutor.prompt, /Tutor the learner.*[\s\S]*Teach recursion/);
    assert.equal(tutor.agent, 'codex');
    assert.match(tutor.prompt, /Teaching depth 3 of 5/);
    await page.click('[data-depth=accept]');
    await page.waitForSelector('[data-depth=return]');
    assert.match(await page.locator('.depth-info').last().innerText(), /Level 4/);
    await page.click('[data-depth=simplify]');
    await page.waitForFunction(() => document.querySelectorAll('.depth-info').length === 3);
    await page.click('[data-depth=return]');
    await page.waitForFunction(() => document.querySelectorAll('.depth-info').length === 4);
    assert.match(await page.locator('.depth-info').last().innerText(), /Back to your lesson/);
    await page.selectOption('#depth-mode', '5');
    await page.fill('#question', 'Reason formally');
    await page.click('#send');
    await page.waitForFunction(() => document.querySelectorAll('.depth-info').length === 5);
    assert.match(await page.locator('.depth-info').last().innerText(), /Level 5/);
    await page.evaluate(() => window.redeStorage.flush());
    db.root.jobs.unshift({
      id: 'stopped',
      threadId: db.root.current,
      main: true,
      prompt: 'Try again',
      start: Date.now(),
      agent: 'Codex',
      type: 'Chat',
      task: 'Try again',
    });
    await page.reload();
    assert.equal(await page.inputValue('#depth-mode'), '5');
    assert.equal(await page.inputValue('#chat-role'), 'Tutor');
    await page.click('#activity');
    assert.match(await page.innerText('#jobs'), /Interrupted/);
    await page.click('[data-retry]');
    assert.equal(await page.inputValue('#question'), 'Try again');
    await page.click('#crumb');
    await page.click('#archive');
    await page.click('#search');
    await page.selectOption('#filter', 'Archived');
    await page.click('#results button');
    await page.click('#archive');
    assert.equal(await page.inputValue('#question'), 'Try again');
    await page.click('[data-thread=old]');
    await page.click('#tools');
    await page.click('#tabs [data-tool=Notes]');
    await page.click('[data-study=duplicate]');
    assert.match(await page.innerText('#document'), /copy/);
    await page.click('#library');
    await page.click('#results [data-note-index="0"]');
    assert.doesNotMatch(await page.innerText('#document h2'), /copy/);
    await page.click('#tabs [data-tool=Exam]');
    await page.click('[data-study=start]');
    await page.click('[data-study=option-0]');
    await page.evaluate(() => window.redeStorage.flush());
    const deadline = db.studies.old.Exam.until;
    await page.reload();
    await page.waitForSelector('[data-study=option-0][aria-pressed=true]');
    assert.equal(db.studies.old.Exam.until, deadline);
    await page.click('#tabs [data-tool=Cards]');
    assert.match(await page.innerText('#document'), /Which animal barks/);
    assert.equal(await page.evaluate(() => localStorage.length), 0);
    await page.click('#search');
    await page.fill('#query', 'Earlier');
    await page.waitForSelector('#history-results button');
    await page.keyboard.press('Escape');
  } else {
    assert.ok((await page.locator('#composer').boundingBox()).height <= 80);
    await page.click('#agent-trigger');
    await page.click('[data-agent=OpenCode]');
    assert.equal(await page.isDisabled('#agent-effort button'), true);
    await page.click('[data-agent=Codex]');
    await page.click('#picker-done');
    await page.click('#tabs [data-tool=Cards]');
    await page.click('[data-study=flip]');
    await page.click('#tabs [data-tool=Quiz]');
    await page.click('[data-study=start]');
    await page.click('[data-study=option-0]');
    await page.click('#tabs [data-tool=Exam]');
    assert.equal(await page.getAttribute('.fs-source-preview', 'href'), 'retrieval.html');
    await page.click('[data-study=start]');
    assert.equal(await page.isVisible('.fs-chat'), false);
    await page.click('#library');
    await page.click('#blank');
    await page.fill('[aria-label="Note title"]', 'Memorable');
    await page.fill('[aria-label="Note body"]', 'Recall this');
    await page.click('[data-form=edit] .fs-primary');
    await page.click('[data-study=topic]');
    await page.fill('[aria-label="Subtopic title"]', 'Search cost');
    await page.fill('[aria-label="Subtopic body"]', 'Search depends on tree height.');
    await page.click('[data-form=topic] .fs-primary');
    await page.reload();
    await page.click('#library');
    await page.fill('#query', 'recall this');
    await page.click('#results button');
    assert.match(await page.innerText('#document'), /Memorable/);
    await page.click('[data-study=contents]');
    await page.click('[data-study=jump-0]');
    assert.match(await page.innerText('.fs-topic'), /Search depends on tree height/);
    await page.click('#new');
    await page.fill('#question', 'Why balance?');
    await page.click('#send');
    await page.click('#activity');
    assert.match(await page.innerText('#jobs'), /Estimating/);
    await page.click('#modal header button');
    await page.click('[data-thread=trees]');
    await page.waitForFunction(() => !document.getElementById('running').textContent);
    assert.doesNotMatch(await page.innerText('#feed'), /roughly halves/);
    await page.click('#search');
    await page.fill('#query', 'roughly halves');
    await page.click('#results button');
    assert.match(await page.innerText('#feed'), /roughly halves/);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await page.click('#tools');
    await page.click('#close');
    await page.click('#expand');
    assert(await page.isVisible('#library'));
    await page.goto('https://rede.test/retrieval.html');
    assert.equal(await page.locator('article').count(), 2);
    await page.uncheck('#lecture');
    await page.check('#personal');
    assert(await page.isDisabled('#start'));
    await page.check('#lecture');
    await page.selectOption('#objective', 'traversal');
    await page.click('#start');
    assert.equal(await page.isVisible('#paper .link'), false);
    await page.click('[data-choice="0"]');
    assert.match(await page.innerText('#paper'), /Correct/);
    await page.click('#paper .link');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'lecture-passage');
  }
  assert.deepEqual(errors, []);
  await page.close();
}
(async () => {
  const browser = await chromium.launch();
  try {
    for (const native of [true, false]) await exercise(browser, native);
  } finally {
    await browser.close();
  }
  console.log('rede browser and simulated desktop checks passed.');
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});

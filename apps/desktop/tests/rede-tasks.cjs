// Task activity regression checks with a persistent in-memory desktop bridge.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const path = require('node:path');

const url = 'https://rede.test/rede.html';
const db = {
  revision: 0,
  root: {
    current: 'a',
    courses: [{ id: 'cs', title: 'Systems' }],
    threads: ['a', 'b', 'c', 'd'].map((id) => ({
      id, title: `Chat ${id}`, course: id === 'd' ? 'cs' : '', draft: '', mode: 'Chat',
      depthMode: 'auto', agent: 'Codex', model: 'Auto', effort: 'Auto', messages: [],
    })),
    timings: {}, jobs: [],
  },
  calls: [],
  held: new Map(),
  recent: [],
};

function bridge(name, args = {}) {
  db.calls.push({ name, args });
  if (name === 'rede_workspace_open') return { revision: db.revision, imported: true, root: db.root, studies: {} };
  if (name === 'rede_workspace_save') {
    if (args.root) db.root = JSON.parse(JSON.stringify(args.root));
    for (const [id, text] of Object.entries(args.drafts || {})) {
      const thread = db.root.threads.find((item) => item.id === id);
      if (thread) thread.draft = text;
    }
    return { revision: ++db.revision };
  }
  if (name === 'list_courses') return [{ id: 'cs', title: 'Systems' }];
  if (name === 'council_view') return {
    lead: 'codex', checker: 'codex',
    agents: ['codex', 'claude', 'opencode', 'antigravity'].map((id) => ({ id, mode: 'automatic' })), approvals: [],
  };
  if (name === 'rede_agent_models') return {codex:['gpt-5.4'], claude:['claude-sonnet-5-5'], opencode:['opencode/gpt-5.4']}[args.agent];
  if (name === 'rede_depth_evidence' || name === 'rede_sources') return [];
  if (name === 'rede_recent_runs') return db.recent;
  if (name === 'rede_chat' || name === 'rede_cited_chat') {
    return new Promise((resolve, reject) => db.held.set(args.requestId, { resolve, reject, args, name }));
  }
  if (name === 'rede_cancel') {
    const request = db.held.get(args.requestId);
    request?.reject(new Error('Request cancelled.'));
    return true;
  }
  if (name === 'disable_close_confirmation' || name === 'enable_close_confirmation' || name === 'log_ui_event') return;
  throw Error(`Unexpected bridge command: ${name}`);
}

(async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.route('**/*', (route) => {
      const file = new URL(route.request().url());
      if (file.origin !== 'https://rede.test') return route.abort();
      return route.fulfill({ path: path.join(__dirname, '../ui', file.pathname) });
    });
    await page.exposeFunction('bridge', bridge);
    await page.addInitScript(() => {
      window.__clock = 1_800_000_000_000;
      Date.now = () => window.__clock;
      window.__TAURI__ = { core: { invoke: (name, args) => window.bridge(name, args) } };
    });
    await page.goto(url);
    await page.waitForSelector('#shell:not([inert])');
    const setAgent = async (agent, model, effort) => {
      await page.click('#agent-trigger');
      if (agent) await page.click(`[data-agent="${agent}"]`);
      if (model) {
        await page.click('#agent-model');
        await page.click(`[data-model="${model}"]`);
      }
      if (effort && effort !== 'Auto') await page.locator('#agent-effort button').getByText(effort).click();
      await page.click('#picker-done');
    };
    const send = async (thread, prompt, agent, model, effort, mode = 'Chat') => {
      await page.click(`[data-thread="${thread}"]`);
      await setAgent(agent, model, effort);
      await page.selectOption('#chat-role', mode);
      await page.fill('#question', prompt);
      const before = db.held.size;
      await page.click('#send');
      for (let attempt = 0; attempt < 100 && db.held.size === before; attempt += 1) await page.waitForTimeout(20);
      assert.equal(db.held.size, before + 1, `"${prompt}" was not sent`);
    };
    const jobsText = async () => {
      await page.click('#activity');
      return page.innerText('#jobs');
    };
    const closeActivity = async () => page.click('#modal header button');
    const waitForMessage = async (thread, text) => {
      for (let attempt = 0; attempt < 100; attempt += 1) {
        if (db.root.threads.find((t) => t.id === thread)?.messages.some((message) => message.text === text)) return;
        await page.waitForTimeout(20);
      }
      assert.fail(`reply did not reach ${thread}: ${text}`);
    };

    // 1. Three concurrent chats retain their selected agent, model, effort and reply destination.
    await send('a', 'Question A', null, 'gpt-5.4', 'High');
    await send('b', 'Question B', 'Claude Code', 'claude-sonnet-5-5', 'Low', 'Tutor');
    await send('c', 'Question C', 'OpenCode', 'opencode/gpt-5.4', 'Auto', 'Reviewer');
    const requests = [...db.held.values()];
    assert.equal(requests.length, 3);
    assert.deepEqual(requests.map((r) => [r.args.agent, r.args.model, r.args.effort]), [
      ['codex', 'gpt-5.4', 'high'], ['claude', 'claude-sonnet-5-5', 'low'], ['opencode', 'opencode/gpt-5.4', 'auto'],
    ]);
    for (const [index, request] of [...requests].reverse().entries()) request.resolve(`Reply ${index}`);
    const saved = () => db.root.threads;
    await page.waitForTimeout(150);
    assert.match(saved().find((t) => t.id === 'a').messages.at(-1).text, /Reply 2/);
    assert.match(saved().find((t) => t.id === 'b').messages.at(-1).text, /Reply 1/);
    assert.match(saved().find((t) => t.id === 'c').messages.at(-1).text, /Reply 0/);

    // 2. Elapsed time follows the page clock.
    await send('a', 'Elapsed clock check', null, null, null);
    const pending = [...db.held.entries()].at(-1);
    await page.click('#activity');
    await page.focus('#jobs [data-cancel]');
    await page.evaluate(() => { window.__clock += 12_000; });
    await page.waitForFunction(() => document.querySelector('#jobs')?.textContent.includes('12s elapsed'));
    assert.ok(await page.evaluate(() => document.activeElement.matches('#jobs [data-cancel]')));
    pending[1].resolve('Done');
    await waitForMessage('a', 'Done');
    await closeActivity();

    // 3. Estimates appear after three matching completed runs and clamp overdue work.
    await page.evaluate(() => window.redeStorage.flush());
    const matching = db.root.jobs.filter((job) => job.agent === 'Codex' && job.model === 'gpt-5.4' && job.effort === 'High' && job.type === 'Chat');
    assert.ok(matching.length < 3, 'estimate is unavailable before three matching runs');
    for (let i = 0; i < 2; i++) {
      await send('a', `Timed run ${i}`, null, null, null);
      const request = [...db.held.values()].at(-1);
      await page.evaluate(() => { window.__clock += 5_000; });
      request.resolve(`Timed reply ${i}`);
      await waitForMessage('a', `Timed reply ${i}`);
    }
    await send('a', 'Timed run third', null, null, null);
    const third = [...db.held.values()].at(-1);
    await page.evaluate(() => { window.__clock += 5_000; });
    third.resolve('Timed reply third');
    await waitForMessage('a', 'Timed reply third');
    await send('a', 'Overdue task', null, null, null);
    await page.click('#activity');
    assert.match(await page.innerText('#jobs'), /~\d+s remaining/);
    await page.evaluate(() => { window.__clock += 90_000; });
    await page.waitForFunction(() => document.querySelector('#jobs')?.textContent.includes('Finishing…'));
    [...db.held.values()].at(-1).resolve('Overdue reply');
    await waitForMessage('a', 'Overdue reply');
    await closeActivity();

    // 4. Cancelling one job leaves two independent jobs running.
    await send('a', 'Cancel A', null, null, null);
    await send('b', 'Keep B', null, null, null);
    await send('c', 'Keep C', null, null, null);
    await page.click('#activity');
    const cancelId = [...db.held.keys()].at(-3);
    const cancelArticle = page.locator('#jobs article').filter({ hasText: 'Cancel A' });
    await cancelArticle.locator('[data-cancel]').click();
    assert.equal(db.held.get(cancelId) !== undefined, true);
    const survivors = [...db.held.entries()].slice(-2);
    assert.equal(survivors.length, 2);
    survivors[0][1].resolve('B finished');
    survivors[1][1].resolve('C finished');
    await waitForMessage('b', 'B finished');
    await waitForMessage('c', 'C finished');
    await closeActivity();

    // 5. A late resolution after cancellation cannot replace the cancellation result.
    await send('d', 'Cancel then late reply', null, null, null);
    await page.click('#activity');
    const lateEntry = [...db.held.entries()].at(-1);
    await page.locator('#jobs article').filter({ hasText: 'Cancel then late reply' }).locator('[data-cancel]').click();
    lateEntry[1].resolve('This late text must stay hidden');
    for (let attempt = 0; attempt < 100 && !saved().find((t) => t.id === 'd').messages.at(-1)?.error; attempt += 1) await page.waitForTimeout(20);
    assert.ok(saved().find((t) => t.id === 'd').messages.at(-1)?.error);
    assert.doesNotMatch(saved().find((t) => t.id === 'd').messages.at(-1).text, /late text/);
    await closeActivity();

    // 6. Reload marks saved active work interrupted and never replays it.
    await send('a', 'Interrupted after restart', null, null, null);
    const beforeReload = db.calls.filter((call) => call.name === 'rede_chat').length;
    await page.evaluate(() => window.redeStorage.flush());
    await page.reload();
    await page.waitForSelector('#shell:not([inert])');
    const interruptedText = await jobsText();
    assert.match(interruptedText, /Interrupted/);
    assert.equal(db.calls.filter((call) => call.name === 'rede_chat').length, beforeReload);

    // 7. Retry stages the question in the composer and sends once only after Send.
    await page.locator('#jobs [data-retry]').first().click();
    assert.equal(await page.inputValue('#question'), 'Interrupted after restart');
    const retryBefore = db.calls.filter((call) => call.name === 'rede_chat').length;
    await page.waitForTimeout(30);
    assert.equal(db.calls.filter((call) => call.name === 'rede_chat').length, retryBefore);
    await page.click('#send');
    for (let attempt = 0; attempt < 100 && db.calls.filter((call) => call.name === 'rede_chat').length < retryBefore + 1; attempt += 1) await page.waitForTimeout(20);
    assert.equal(db.calls.filter((call) => call.name === 'rede_chat').length, retryBefore + 1);
    [...db.held.values()].at(-1).resolve('Retry success');
    await waitForMessage('a', 'Retry success');

    // 8. Retry keeps a draft that already belongs to the student.
    db.root.jobs.unshift({ id: 'old-fail', threadId: 'a', main: true, prompt: 'Old failed question', start: Date.now(), end: Date.now(), error: true, agent: 'Codex', model: 'Auto', effort: 'Auto', type: 'Chat', task: 'Old failed question' });
    await page.reload();
    await page.waitForSelector('#shell:not([inert])');
    await page.click('#activity');
    await page.locator('#jobs [data-retry]').first().click();
    await page.fill('#question', 'Student draft in progress');
    await page.click('#activity');
    await page.locator('#jobs [data-retry]').first().click();
    assert.match(await page.innerText('#modal'), /Draft already in progress/);

    // 9. A failed task retains its question in the composer for another attempt.
    await page.keyboard.press('Escape');
    await page.fill('#question', 'Question after a failed task');
    const failedCallCount = db.calls.filter((call) => call.name === 'rede_chat').length;
    const heldBefore = db.held.size;
    await page.click('#send');
    for (let attempt = 0; attempt < 100 && db.held.size === heldBefore; attempt += 1) await page.waitForTimeout(20);
    assert.equal(db.held.size, heldBefore + 1);
    const failed = [...db.held.entries()].at(-1);
    failed[1].reject(new Error('Bridge offline'));
    for (let attempt = 0; attempt < 100 && await page.inputValue('#question') !== 'Question after a failed task'; attempt += 1) await page.waitForTimeout(20);
    assert.equal(await page.inputValue('#question'), 'Question after a failed task');
    assert.equal(db.calls.filter((call) => call.name === 'rede_chat').length, failedCallCount + 1);
    await page.fill('#question', 'A different draft');
    const retryCount = db.held.size;
    await page.locator('#messages [data-try-again]').last().click();
    for (let attempt = 0; attempt < 100 && db.held.size === retryCount; attempt += 1) await page.waitForTimeout(20);
    assert.equal(db.held.size, retryCount + 1);
    const retried = [...db.held.values()].at(-1);
    assert.ok(!retried.args.history.some((message) => message.text === 'Question after a failed task'));
    assert.equal(await page.inputValue('#question'), 'A different draft');
    retried.resolve('Reply after retry');
    await waitForMessage('a', 'Reply after retry');
    const retriedMessages = saved().find((t) => t.id === 'a').messages;
    assert.equal(retriedMessages.filter((message) => message.role === 'user' && message.text === 'Question after a failed task').length, 1);
    assert.equal(await page.inputValue('#question'), 'A different draft');
    await page.fill('#question', 'Question that fails again');
    const sameDraftRetryCount = db.held.size;
    await page.click('#send');
    for (let attempt = 0; attempt < 100 && db.held.size === sameDraftRetryCount; attempt += 1) await page.waitForTimeout(20);
    [...db.held.values()].at(-1).reject(new Error('Bridge offline again'));
    for (let attempt = 0; attempt < 100 && !(await page.locator('#messages [data-try-again]').count()); attempt += 1) await page.waitForTimeout(20);
    const failedAgainCount = db.held.size;
    await page.locator('#messages [data-try-again]').last().click();
    assert.equal(await page.inputValue('#question'), '');
    for (let attempt = 0; attempt < 100 && db.held.size === failedAgainCount; attempt += 1) await page.waitForTimeout(20);
    [...db.held.values()].at(-1).resolve('Second retry success');
    await waitForMessage('a', 'Second retry success');
    assert.equal(await page.inputValue('#question'), '');
    assert.equal(saved().find((t) => t.id === 'a').messages.filter((message) => message.role === 'user' && message.text === 'Question that fails again').length, 1);
    // A failed depth action is retried as that action, with the original user question.
    const depthThread = db.root.threads.find((t) => t.id === 'a');
    depthThread.mode = 'Tutor';
    depthThread.messages.push({role:'user', text:'Go one level deeper.', depthAction:'deeper'}, {role:'assistant', text:'depth failed', error:true});
    await page.reload();
    await page.waitForSelector('#shell:not([inert])');
    const depthCount = db.held.size;
    await page.locator('#messages [data-try-again]').last().click();
    for (let attempt = 0; attempt < 100 && db.held.size === depthCount; attempt += 1) await page.waitForTimeout(20);
    assert.equal(db.held.size, depthCount + 1);
    [...db.held.values()].at(-1).resolve('Depth retry success');
    await waitForMessage('a', 'Depth retry success');
    assert.equal(saved().find((t) => t.id === 'a').messages.at(-2).depthAction, 'deeper');

    // Activity buttons retain their job ID when old finished jobs are pruned.
    await page.click('#activity');
    assert.ok(await page.locator('#jobs button[data-job-id]').count());
    await page.keyboard.press('Escape');
    // 10. Empty course IDs stay unassigned in recent activity.
    db.recent = [{ runId: 'unassigned-run', courseId: '', stage: 'Student task', state: 'running' }];
    await page.click('#activity');
    await page.waitForSelector('#runs [data-run="unassigned-run"]');
    const run = await page.locator('#runs [data-run="unassigned-run"]').innerText();
    assert.match(run, /Student task.*running/);
    assert.doesNotMatch(run, /Systems/);

    // 11. Keyboard access and both narrow and wide layouts keep the task list inside the viewport.
    await page.keyboard.press('Escape');
    await page.click('#activity');
    await page.locator('#jobs article button').first().focus();
    await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => document.activeElement.tagName), 'BUTTON');
    for (const width of [390, 1280]) {
      await page.setViewportSize({ width, height: 850 });
      const box = await page.locator('#jobs').evaluate((node) => ({ left: node.getBoundingClientRect().left, right: node.getBoundingClientRect().right, scroll: document.documentElement.scrollWidth }));
      assert.ok(box.left >= -1 && box.right <= width + 1 && box.scroll <= width, `${width}px task list overflow: ${JSON.stringify(box)}`);
    }
    // Browse and draft while the original chat is still waiting for its answer.
    await page.keyboard.press('Escape');
    await send('a', 'Long question\n'.repeat(90), null, null, null);
    const main = [...db.held.values()].at(-1);
    await page.click('#search');
    await page.fill('#query', 'Chat b');
    await page.click('#modal header button');
    await page.click('#tools');
    await page.click('#tabs [data-tool=Cards]');
    await page.click('#tabs [data-tool=Notes]');
    await page.fill('#question', 'Next question');
    await page.locator('#feed').evaluate((feed) => { feed.scrollTop = 0; });
    assert.ok(await page.locator('#feed').evaluate((feed) => feed.scrollHeight > feed.clientHeight));
    await page.focus('[data-thread=b]');
    main.resolve('Answer while browsing');
    await waitForMessage('a', 'Answer while browsing');
    assert.equal(await page.evaluate(() => document.activeElement.dataset.thread), 'b');
    assert.equal(await page.locator('#feed').evaluate((feed) => feed.scrollTop), 0);
    assert.equal(await page.inputValue('#question'), 'Next question');
    assert.ok(await page.isVisible('#study'));
    assert.ok(await page.isEnabled('#send'));

    const side = page.locator('.fs-chat input');
    const beforeSide = db.held.size;
    await side.fill('Explain this note');
    await side.press('Enter');
    for (let i = 0; i < 100 && db.held.size === beforeSide; i++) await page.waitForTimeout(20);
    assert.equal(db.held.size, beforeSide + 1);
    const sideRequest = [...db.held.values()].at(-1);
    await side.fill('Follow up');
    await page.click('#tabs [data-tool=Cards]');
    await page.click('#tabs [data-tool=Notes]');
    assert.equal(await side.inputValue(), 'Follow up');
    await side.focus();
    await side.press('Home');
    sideRequest.resolve('Side answer');
    await page.waitForSelector('.fs-chat section:has-text("Side answer")');
    assert.equal(await side.inputValue(), 'Follow up');
    assert.ok(await side.evaluate((input) => input === document.activeElement && input.selectionStart === 0));
    assert.deepEqual(errors, []);
    await page.close();
  } finally {
    await browser.close();
  }
  console.log('rede task activity checks passed.');
})();

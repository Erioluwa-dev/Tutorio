// Full Phase 2 study journey with sample content and an in-memory desktop bridge.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const path = require('node:path');

const url = 'https://rede.test/rede.html';
const screenshotDir = path.resolve(__dirname, '../../../docs/rede');
const luminance = (color) => {
  const [red, green, blue] = color.match(/\d+/g).slice(0, 3).map(Number);
  const linear = (value) => {
    value /= 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue);
};
const contrast = (foreground, background) => {
  const a = luminance(foreground);
  const b = luminance(background);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
};

(async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.setDefaultTimeout(5000);
    await page.route('**/*', (route) => {
      const file = new URL(route.request().url());
      if (file.origin !== 'https://rede.test') return route.abort();
      return route.fulfill({ path: path.join(__dirname, '../ui', file.pathname) });
    });
    await page.addInitScript(() => {
      window.__TAURI__ = {
        core: {
          invoke: async (name, args = {}) => {
            if (name === 'list_courses') return [{ id: 'cs', title: 'Data Structures' }];
            if (name === 'council_view')
              return { lead: 'codex', checker: 'codex', agents: [{ id: 'codex', mode: 'automatic' }] };
            if (name === 'rede_codex_models') return ['sample-model'];
            if (name === 'rede_workspace_open')
              return {
                revision: 1,
                imported: true,
                root: {
                  current: 'trees',
                  threads: [
                    {
                      id: 'trees',
                      title: 'Binary search trees',
                      course: 'cs',
                      draft: '',
                      mode: 'Chat',
                      depthMode: 'auto',
                      agent: 'Codex',
                      model: 'Auto',
                      effort: 'Auto',
                      messages: [
                        { role: 'user', text: 'How does a binary search tree work?' },
                        {
                          role: 'assistant',
                          agent: 'Codex',
                          example: true,
                          text: 'Compare the target with the current node. To find 6, go left from 8 to 3, then right to 6.',
                        },
                      ],
                    },
                    {
                      id: 'linked',
                      title: 'Linked lists',
                      course: 'cs',
                      draft: '',
                      mode: 'Chat',
                      depthMode: 'auto',
                      agent: 'Codex',
                      model: 'Auto',
                      effort: 'Auto',
                      messages: [],
                    },
                  ],
                  timings: {},
                },
                studies: {},
              };
            if (name === 'rede_workspace_save') return { revision: args.revision + 1 };
            if (name === 'rede_depth_evidence') return [];
            if (name === 'rede_chat') {
              if (args.prompt.startsWith('Create 5 revision flashcards'))
                return JSON.stringify([['Question from the sample reply?', 'A sample answer']]);
              return 'A sample tutor reply for this study session.';
            }
            if (name === 'load_draft') return { content: '' };
            if (name === 'rede_recent_runs') return [];
            if (name === 'disable_close_confirmation' || name === 'council_action') return;
            throw Error(`Unexpected bridge command: ${name}`);
          },
        },
      };
    });

    await page.goto(url);
    await page.waitForSelector('#shell:not([inert])');
    await page.click('[data-thread=trees]');
    const originalDraft = 'Keep this unsent course question';
    await page.fill('#question', originalDraft);
    await page.click('[data-thread=linked]');
    assert.match(await page.innerText('#crumb'), /Linked lists/);
    await page.click('[data-thread=trees]');
    assert.equal(await page.inputValue('#question'), originalDraft);
    assert.match(await page.innerText('#crumb'), /Data Structures\s+Binary search trees/);

    // Make a genuinely scrollable conversation and ensure opening and closing Study leaves its place intact.
    await page.evaluate(() => {
      const spacer = document.createElement('div');
      spacer.style.height = '1500px';
      document.querySelector('#messages').append(spacer);
      document.querySelector('#feed').scrollTop = 73;
    });
    const beforeStudyScroll = await page.locator('#feed').evaluate((feed) => feed.scrollTop);
    await page.click('#tools');
    await page.click('#close');
    assert.equal(await page.inputValue('#question'), originalDraft);
    assert.equal(await page.locator('#feed').evaluate((feed) => feed.scrollTop), beforeStudyScroll);

    // A blocked Notebook result must leave the current conversation and composer untouched.
    await page.evaluate(() => {
      window.redeStorage.setStudy('linked', {
        notes: [
          { title: 'Earlier saved note', body: 'Searchable notebook note.', authored: true, versions: [] },
          { title: 'Current note', body: 'Current body.', authored: true, versions: [] },
        ],
        active: 1,
        draft: { type: 'topic', index: 1, title: 'Unfinished topic', body: 'Do not drop this.' },
        cards: [], pos: 0, learned: [], chats: {},
      });
    });
    await page.click('#library');
    await page.fill('#query', 'Searchable notebook note');
    await page.click('#results [data-note-index="0"]');
    assert.match(await page.innerText('#modal header'), /Finish your draft/);
    assert.match(await page.innerText('#crumb'), /Binary search trees/);
    assert.equal(await page.inputValue('#question'), originalDraft);
    await page.keyboard.press('Escape');

    // Tutor reply -> note -> subtopic draft -> side question -> deck, then return to the same draft.
    await page.click('#messages [data-note]');
    await page.click('#tabs [data-tool=Notes]');
    await page.click('[data-study=topic]');
    await page.fill('[aria-label="Subtopic title"]', 'Drafted study section');
    await page.fill('[aria-label="Subtopic body"]', 'This text must survive every tool switch.');
    const sideQuestion = page.locator('.fs-chat input').first();
    await sideQuestion.fill('Ask a sample side question');
    await sideQuestion.press('Enter');
    await page.waitForSelector('.fs-chat section:has-text("sample tutor reply")');
    await page.click('#tabs [data-tool=Cards]');
    await page.click('[data-study=add]');
    await page.fill('[aria-label="Question"]', 'Sample deck question');
    await page.fill('[aria-label="Answer"]', 'Sample deck answer');
    await page.click('[data-form=card] .fs-primary');
    await page.click('#tabs [data-tool=Notes]');
    assert.equal(await page.inputValue('[aria-label="Subtopic title"]'), 'Drafted study section');
    assert.equal(await page.inputValue('[aria-label="Subtopic body"]'), 'This text must survive every tool switch.');
    assert.match(await page.innerText('#document'), /Binary search trees/);

    await page.click('#tabs [data-tool=Exam]');
    assert.match(await page.innerText('#document'), /Practice scores stay separate from course progress/);
    assert.match(await page.innerText('#document'), /Open graded course assessments/);
    await page.click('[data-study=start]');
    assert.ok((await page.locator('[data-study^="option-"]').count()) > 0);
    await page.click('#tabs [data-tool=Notes]');

    for (const width of [390, 800, 1280, 1600]) {
      await page.setViewportSize({ width, height: 900 });
      await page.waitForTimeout(50);
      const layout = await page.evaluate(() => ({
        viewport: window.innerWidth,
        document: document.documentElement.scrollWidth,
        shell: document.querySelector('#shell').getBoundingClientRect().width,
        study: document.querySelector('#study').getBoundingClientRect().width,
      }));
      assert.ok(
        layout.document <= layout.viewport,
        `horizontal overflow at ${width}px: ${JSON.stringify(layout)}`,
      );
      assert.ok(layout.study > 0, `study pane clipped at ${width}px`);
      assert.equal(await page.locator('#tabs [data-tool=Notes]').innerText(), 'Notes');
      const colors = await page.evaluate(() =>
        ['#tree .label', '#tree button.thread', '#rail nav button:not(#new)', '#tabs button'].map((selector) =>
          getComputedStyle(document.querySelector(selector)).color,
        ),
      );
      assert.ok(
        contrast(colors[0], 'rgb(237, 245, 255)') >= 4.5,
        'sidebar section label contrast is below 4.5:1',
      );
      assert.ok(contrast(colors[1], 'rgb(237, 245, 255)') >= 4.5, 'thread label contrast is below 4.5:1');
      assert.ok(contrast(colors[2], 'rgb(237, 245, 255)') >= 4.5, 'navigation label contrast is below 4.5:1');
      assert.ok(contrast(colors[3], 'rgb(251, 253, 255)') >= 4.5, 'study tab contrast is below 4.5:1');
      if (width === 390 || width === 1600)
        await page.screenshot({ path: path.join(screenshotDir, `rede-session-${width}.png`), fullPage: true });
    }
    await page.locator('[aria-label="Subtopic title"]').focus();
    assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-label')), 'Subtopic title');
    const focusStyle = await page
      .locator('[aria-label="Subtopic title"]')
      .evaluate((node) => getComputedStyle(node).outlineStyle);
    assert.notEqual(focusStyle, 'none');
    assert.deepEqual(errors, []);
    console.log('rede full study session, search guard, and responsive checks passed.');
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

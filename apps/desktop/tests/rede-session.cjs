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

const auditSelectors = {
  native: ['#shell', '#rail', '#chat', '#study', '#study header', '#document', '#tabs', '#question'],
  embedded: ['#course-nav', '#course-tabs', '#content', '#chat-view', '#pane-study', '#pane-assessments', '#study-concepts', '#assessment-list', '#chat-pane-root', '.chat-column', '.chat-composer'],
};

async function auditLayout(context, width, kind, label) {
  const audit = await context.evaluate(({ selectors }) => {
    const isVisible = (el) => {
      if (!el) return false;
      const style = getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
      if (el.closest('[hidden]')) return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 0.5 && rect.height > 0.5;
    };
    const parseColor = (value) => {
      const match = String(value).match(/rgba?\(([^)]+)\)/);
      if (!match) return null;
      const parts = match[1].split(/[,\s/]+/).filter(Boolean).map(Number);
      if (parts.length < 3 || parts.some((number) => Number.isNaN(number))) return null;
      return { r: parts[0], g: parts[1], b: parts[2], a: parts.length > 3 ? parts[3] : 1 };
    };
    const blend = (foreground, background) => {
      const alpha = foreground.a + background.a * (1 - foreground.a);
      return {
        r: (foreground.r * foreground.a + background.r * background.a * (1 - foreground.a)) / alpha,
        g: (foreground.g * foreground.a + background.g * background.a * (1 - foreground.a)) / alpha,
        b: (foreground.b * foreground.a + background.b * background.a * (1 - foreground.a)) / alpha,
        a: alpha,
      };
    };
    const effectiveBackground = (el) => {
      const layers = [];
      for (let node = el; node; node = node.parentElement) {
        const color = parseColor(getComputedStyle(node).backgroundColor);
        if (color && color.a > 0) {
          layers.push(color);
          if (color.a >= 0.999) break;
        }
      }
      let result = { r: 255, g: 255, b: 255, a: 1 };
      for (let index = layers.length - 1; index >= 0; index -= 1) result = blend(layers[index], result);
      return result;
    };
    const rgb = (color) => `rgb(${Math.round(color.r)}, ${Math.round(color.g)}, ${Math.round(color.b)})`;

    const visibleButtons = [...document.querySelectorAll('button')].filter(isVisible).map((button) => {
      const labelledBy = button.getAttribute('aria-labelledby');
      let name = button.getAttribute('aria-label') || '';
      if (!name && labelledBy)
        name = labelledBy.split(/\s+/).map((id) => document.getElementById(id)?.textContent || '').join(' ').trim();
      if (!name) name = (button.innerText || button.textContent || button.title || '').trim();
      const rect = button.getBoundingClientRect();
      return { name, id: button.id, left: rect.left, right: rect.right };
    });

    const unlabeled = visibleButtons.filter((button) => !button.name);
    const textSamples = [...document.querySelectorAll('body *')]
      .filter((el) => {
        if (!isVisible(el) || el.closest('[inert]') || el.closest('.sr-only') || el.closest('.chat-sr')) return false;
        if (el.closest('button:disabled, button[aria-disabled="true"], [aria-disabled="true"]')) return false;
        if (el.matches('script, style, option, input, textarea, select, svg, path, circle, rect')) return false;
        return [...el.childNodes].some((node) => node.nodeType === 3 && node.textContent.trim().length > 0);
      })
      .map((el) => {
        const style = getComputedStyle(el);
        const background = effectiveBackground(el);
        const foreground = parseColor(style.color);
        const color = foreground ? rgb(foreground.a < 1 ? blend(foreground, background) : foreground) : style.color;
        const className =
          typeof el.className === 'string' && el.className.trim()
            ? '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.')
            : '';
        return {
          selector: (el.id ? `#${el.id}` : el.tagName.toLowerCase()) + className,
          text: el.textContent.trim().replace(/\s+/g, ' ').slice(0, 80),
          color,
          background: rgb(background),
          style,
        };
      });

    const clipped = [];
    for (const selector of selectors) {
      for (const el of document.querySelectorAll(selector)) {
        if (!isVisible(el)) continue;
        const rect = el.getBoundingClientRect();
        if (rect.left < -1 || rect.right > window.innerWidth + 1) {
          clipped.push({
            selector,
            left: Math.round(rect.left * 10) / 10,
            right: Math.round(rect.right * 10) / 10,
            viewport: window.innerWidth,
          });
        }
      }
    }
    const overflowing = [...document.querySelectorAll(selectors.join(','))].filter(isVisible).flatMap((el) => {
      if (el.scrollWidth > el.clientWidth + 1 && !['auto', 'scroll'].includes(getComputedStyle(el).overflowX)) {
        return [{ selector: el.id ? `#${el.id}` : el.className, scrollWidth: el.scrollWidth, clientWidth: el.clientWidth }];
      }
      return [];
    });

    const offscreenControls = [...document.querySelectorAll('button, a[href], input, textarea, select, [tabindex]:not([tabindex="-1"])')]
      .filter((el) => isVisible(el) && !el.closest('[inert]'))
      .flatMap((el) => {
        const rect = el.getBoundingClientRect();
        if (rect.left < -1 || rect.right > window.innerWidth + 1) {
          return [{
            selector: el.id ? `#${el.id}` : el.tagName.toLowerCase(),
            label: (el.getAttribute('aria-label') || el.innerText || el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 60),
            left: Math.round(rect.left * 10) / 10,
            right: Math.round(rect.right * 10) / 10,
            viewport: window.innerWidth,
          }];
        }
        return [];
      });

    return {
      viewport: window.innerWidth,
      documentWidth: document.documentElement.scrollWidth,
      bodyWidth: document.body.scrollWidth,
      unlabeled,
      clipped,
      overflowing,
      offscreenControls,
      textSamples: textSamples.map(({ selector, text, color, background }) => ({ selector, text, color, background })),
      buttonCount: visibleButtons.length,
    };
  }, { selectors: auditSelectors[kind] });

  assert.ok(
    audit.documentWidth <= audit.viewport && audit.bodyWidth <= audit.viewport + 1,
    `horizontal overflow in ${label} at ${width}px: ${JSON.stringify(audit)}`,
  );
  assert.ok(audit.buttonCount > 0, `no visible buttons in ${label} at ${width}px`);
  assert.deepEqual(audit.unlabeled, [], `unlabelled visible buttons in ${label} at ${width}px`);
  assert.deepEqual(audit.clipped, [], `clipped main regions in ${label} at ${width}px`);
  assert.deepEqual(audit.overflowing, [], `clipped content in ${label} at ${width}px`);
  assert.deepEqual(audit.offscreenControls, [], `controls outside the viewport in ${label} at ${width}px`);
  const lowContrast = audit.textSamples
    .map((sample) => ({ ...sample, ratio: contrast(sample.color, sample.background) }))
    .filter((sample) => sample.ratio < 4.5);
  assert.deepEqual(
    lowContrast.map(({ selector, text, color, background, ratio }) => ({
      selector,
      text,
      color,
      background,
      ratio: Math.round(ratio * 100) / 100,
    })),
    [],
    `text contrast below 4.5:1 in ${label} at ${width}px`,
  );
}

async function auditKeyboardFocus(context, page, label) {
  await context.evaluate(() => {
    const signature = (node) => {
      const style = getComputedStyle(node);
      return [
        style.outlineStyle,
        style.outlineWidth,
        style.outlineColor,
        style.borderTopColor,
        style.borderRightColor,
        style.borderBottomColor,
        style.borderLeftColor,
        style.boxShadow,
        style.backgroundColor,
      ].join('|');
    };
    const baselines = new WeakMap();
    const collect = (el) => {
      baselines.set(el, [signature(el), signature(el.parentElement), signature(el.parentElement?.parentElement)]);
    };
    for (const el of document.querySelectorAll('button, a[href], input, textarea, select, [tabindex]:not([tabindex="-1"])')) {
      collect(el);
    }
    window.__focusAudit = { baselines, signature };
    document.body.setAttribute('tabindex', '-1');
    document.body.focus();
  });
  const focused = [];
  for (let index = 0; index < 8; index += 1) {
    await page.keyboard.press('Tab');
    const info = await context.evaluate(() => {
      const el = document.activeElement;
      if (!el || el === document.body || el === document.documentElement) return null;
      const rect = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      const { baselines, signature } = window.__focusAudit;
      const baseline = baselines.get(el);
      const current = [signature(el), signature(el.parentElement), signature(el.parentElement?.parentElement)];
      const changed = baseline ? current.some((value, position) => value !== baseline[position]) : true;
      const labelText = (el.getAttribute('aria-label') || el.innerText || el.textContent || el.title || '').trim().replace(/\s+/g, ' ').slice(0, 50);
      return {
        tag: el.tagName,
        id: el.id,
        label: labelText,
        visible: rect.width > 0.5 && rect.height > 0.5,
        focusVisible: el.matches(':focus-visible'),
        outlineStyle: style.outlineStyle,
        outlineWidth: parseFloat(style.outlineWidth) || 0,
        changed,
        left: rect.left,
        right: rect.right,
        viewport: window.innerWidth,
      };
    });
    if (!info) break;
    assert.ok(info.visible, `focused control is clipped or hidden in ${label}: ${JSON.stringify(info)}`);
    assert.ok(info.focusVisible, `keyboard focus is not visible in ${label}: ${JSON.stringify(info)}`);
    assert.ok(
      info.changed,
      `keyboard focus produces no visible style change in ${label}: ${JSON.stringify(info)}`,
    );
    assert.ok(
      info.left >= -1 && info.right <= info.viewport + 1,
      `focused control is outside the viewport in ${label}: ${JSON.stringify(info)}`,
    );
    focused.push(info);
  }
  assert.ok(focused.length >= 3, `fewer than three keyboard-focusable controls reached in ${label}`);
  await context.evaluate(() => {
    delete window.__focusAudit;
    document.body.removeAttribute('tabindex');
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  });
}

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
      if (window.parent !== window) return;
      window.__bridgeCalls = [];
      window.__TAURI__ = {
        core: {
          invoke: async (name, args = {}) => {
            window.__bridgeCalls.push({ name, args });
            if (name === 'list_courses') return [{ id: 'cs', title: 'Data Structures' }];
            if (name === 'council_view')
              return {
                lead: 'codex',
                checker: 'codex',
                agents: [{ id: 'codex', mode: 'automatic' }],
                approvals: [],
              };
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
            if (name === 'save_draft') return { updatedAt: '2026-04-04' };
            if (name === 'rede_recent_runs') return [];
            if (name === 'study_today' || name === 'today_reminders' || name === 'council_pending') return [];
            if (name === 'chat_view')
              return {
                messages: [
                  {
                    id: 1,
                    role: 'learner',
                    text: 'Earlier course question: how do AVL rotations work?',
                    created: '2026-04-01T09:00:00Z',
                    card: null,
                    steps: [],
                  },
                  {
                    id: 2,
                    role: 'agent',
                    text: 'An AVL rotation restores height balance after an insertion.',
                    created: '2026-04-01T09:01:00Z',
                    card: null,
                    steps: [],
                  },
                ],
                notice: null,
              };
            if (name === 'plan_view') return null;
            if (name === 'study_view')
              return {
                courseId: 'cs',
                title: 'Data Structures',
                topic: 'Binary search trees',
                examDate: '2026-05-01',
                targetPercent: 80,
                targetGrade: 'A',
                familiarity: 'intermediate',
                universityLevel: 200,
                syllabus: 'Trees and traversal',
                preparedness: 60,
                hoursPerWeek: 6,
                images: [],
                roadmap: [
                  {
                    title: 'Binary search trees',
                    summary: 'Ordered trees used for fast search.',
                    subtopics: ['Search', 'Insertion'],
                    conceptId: 'c1',
                    generated: true,
                  },
                ],
                concepts: [
                  {
                    id: 'c1',
                    title: 'Binary search trees',
                    summary: 'A binary search tree keeps smaller keys in the left subtree.',
                    body: 'Left subtree keys are smaller than the node; right subtree keys are larger.',
                    bodyMath: [],
                    inlineMath: [],
                    formulas: [],
                    example: 'To find 6, start at 8 and go left to 3, then right to 6.',
                    diagrams: [],
                    exampleMath: [],
                    exampleInlineMath: [],
                    assessmentOptions: [
                      { kind: 'quiz', count: 5 },
                      { kind: 'mock', count: 5 },
                    ],
                    practiceDirection: 'Try inserting 4, 2 and 7 into an empty tree.',
                    source: 'Sample lesson',
                    mastery: 'developing',
                    reviewAt: null,
                    attemptCount: 2,
                  },
                ],
                notesPdfReady: true,
                activities: [
                  {
                    id: 'bst-practice',
                    conceptId: 'c1',
                    kind: 'practice',
                    title: 'Guided practice · Binary search trees',
                    instructions: 'Try each question and check your understanding.',
                    format: 'choice',
                    allowedHelp: true,
                    durationMinutes: null,
                    rubric: [],
                    questionCount: 2,
                    questions: [],
                  },
                  {
                    id: 'bst-exam',
                    conceptId: 'c1',
                    kind: 'exam',
                    title: 'Timed mock · Binary search trees',
                    instructions: 'Complete this mock independently.',
                    format: 'choice',
                    allowedHelp: false,
                    durationMinutes: 20,
                    rubric: [],
                    questionCount: 3,
                    questions: [],
                  },
                ],
                attempts: [],
                next: {
                  title: 'Study Binary search trees',
                  description: 'Read the worked example and explain the key idea.',
                  conceptId: 'c1',
                  activityId: null,
                  roadmapSubtopic: null,
                },
                readiness: {
                  percent: 0,
                  covered: 0,
                  total: 1,
                  roadmapTotal: 1,
                  roadmapGenerated: 1,
                  targetPercent: 80,
                  familiarity: 'intermediate',
                  universityLevel: 200,
                  examDate: '2026-05-01',
                  preparedness: 60,
                  hoursPerWeek: 6,
                  exam: {
                    status: 'ready',
                    percent: 0,
                    daysLeft: 10,
                    line: "You're 0% ready for Data Structures",
                    boost: null,
                  },
                },
              };
            if (name === 'log_ui_event' || name === 'disable_close_confirmation' || name === 'council_action') return;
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

    // Tutor reply -> note -> selected copy -> subtopic draft -> side question -> deck, then return to the same note and draft.
    await page.click('#messages [data-note]');
    assert.match(await page.innerText('#document'), /Compare the target with the current node/);
    await page.click('[data-study=duplicate]');
    assert.match(await page.innerText('#document h2'), /Binary search trees \(copy\)/);
    await page.click('#tabs [data-tool=Notes]');
    await page.click('[data-study=topic]');
    assert.match(await page.innerText('#document .fs-form small'), /In Binary search trees \(copy\)/);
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
    assert.match(await page.innerText('#document'), /In Binary search trees \(copy\)/);

    // Before starting either native practice mode, the study pane says practice stays separate from progress
    // and points to the graded course assessments.
    await page.click('#tabs [data-tool=Quiz]');
    assert.match(await page.innerText('#document'), /Practice scores stay separate from course progress/);
    assert.match(await page.innerText('#document'), /Open graded course assessments/);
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
      await auditLayout(page, width, 'native', 'native shell');
      await auditKeyboardFocus(page, page, `native shell at ${width}px`);
      await page.screenshot({ path: path.join(screenshotDir, `rede-session-${width}.png`), fullPage: true });
    }
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.locator('[aria-label="Subtopic title"]').focus();
    assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-label')), 'Subtopic title');
    const focusStyle = await page
      .locator('[aria-label="Subtopic title"]')
      .evaluate((node) => getComputedStyle(node).outlineStyle);
    assert.notEqual(focusStyle, 'none');
    await page.evaluate(() => document.activeElement?.blur());

    assert.equal(await page.inputValue('[aria-label="Subtopic title"]'), 'Drafted study section');
    assert.equal(await page.inputValue('[aria-label="Subtopic body"]'), 'This text must survive every tool switch.');
    assert.equal(await page.inputValue('#question'), originalDraft);

    // Embedded course workspace: earlier conversation -> Study -> Assessments -> back to the same conversation.
    const parentFeedScroll = await page.locator('#feed').evaluate((feed) => feed.scrollTop);
    assert.ok(parentFeedScroll > 0, 'native conversation should still be scrolled before opening the course view');
    assert.equal(await page.evaluate(() => window.redeCourseOpen('cs', 'chat')), true);
    await page.waitForSelector('#course-frame');
    const frame = page.frameLocator('#course-frame');
    const embedded = page.frames().find((item) => item !== page.mainFrame());
    assert.ok(embedded, 'embedded course frame was not created');
    await frame.locator('.chat-composer textarea').waitFor();
    await frame.locator('.chat-body').filter({ hasText: 'Earlier course question: how do AVL rotations work?' }).waitFor();
    await frame.locator('.chat-body').filter({ hasText: 'An AVL rotation restores height balance after an insertion.' }).waitFor();
    assert.equal(await frame.locator('#course-switch').inputValue(), 'cs');
    assert.equal(await frame.locator('#location-title').innerText(), 'Data Structures');
    assert.equal(await frame.locator('#tab-chat').getAttribute('aria-current'), 'page');

    const embeddedScroll = await frame.locator('.chat-body').evaluate((body) => {
      const spacer = document.createElement('div');
      spacer.id = 'test-embedded-scroll-spacer';
      spacer.style.height = '1600px';
      body.append(spacer);
      body.scrollTop = 160;
      return {
        scrollTop: body.scrollTop,
        scrollHeight: body.scrollHeight,
        clientHeight: body.clientHeight,
        overflowY: getComputedStyle(body).overflowY,
      };
    });
    assert.ok(
      embeddedScroll.scrollHeight > embeddedScroll.clientHeight && embeddedScroll.scrollTop > 0,
      `embedded conversation did not scroll: ${JSON.stringify(embeddedScroll)}`,
    );
    const embeddedDraft = 'Unsent embedded course question';
    await frame.locator('.chat-composer textarea').fill(embeddedDraft);

    // Pre-start clarity in Study and Assessments, before any assessment start is pressed.
    await frame.locator('#tab-study').click();
    await frame.locator('#pane-study').waitFor();
    await frame.locator('#study-concepts .study-note-card').waitFor();
    assert.equal(await frame.locator('#tab-study').getAttribute('aria-current'), 'page');
    const studyProgressNote = await frame.locator('#study-progress-note').innerText();
    assert.match(studyProgressNote, /Practice quizzes allow help/);
    assert.match(studyProgressNote, /checking your understanding/);
    assert.match(studyProgressNote, /unassisted practice attempt still counts toward progress/);
    assert.match(studyProgressNote, /Course mastery and exam readiness count only unassisted scores/);
    assert.match(studyProgressNote, /graded assessments count when completed independently/);
    assert.match(studyProgressNote, /marked as helped is excluded/);
    await frame.locator('button', { hasText: 'Generate practice quiz' }).waitFor();
    await frame.locator('button', { hasText: 'Generate timed mock' }).waitFor();

    for (const width of [390, 800, 1280, 1600]) {
      await page.setViewportSize({ width, height: 900 });
      await page.waitForTimeout(50);
      await auditLayout(embedded, width, 'embedded', 'embedded course view');
      await auditKeyboardFocus(embedded, page, `embedded course view at ${width}px`);
      await page.screenshot({
        path: path.join(screenshotDir, `rede-session-embedded-${width}.png`),
        fullPage: true,
      });
    }
    await page.setViewportSize({ width: 1280, height: 900 });

    await frame.locator('#tab-assessments').click();
    await frame.locator('#pane-assessments').waitFor();
    await frame.locator('#assessment-list .assessment-card').first().waitFor();
    assert.equal(await frame.locator('#tab-assessments').getAttribute('aria-current'), 'page');
    const assessmentsProgressNote = await frame.locator('#assessments-progress-note').innerText();
    assert.match(assessmentsProgressNote, /Only unassisted scores count toward course mastery and exam readiness/);
    assert.match(assessmentsProgressNote, /marked as helped is excluded/);
    assert.match(assessmentsProgressNote, /Help allowed/);
    assert.match(assessmentsProgressNote, /Independent work/);
    const practiceCard = frame.locator('#assessment-list .assessment-card').filter({ hasText: 'Guided practice' });
    const gradedCard = frame.locator('#assessment-list .assessment-card').filter({ hasText: 'Timed mock' });
    assert.match(await practiceCard.innerText(), /Help allowed/);
    assert.match(await practiceCard.innerText(), /Counts only if unassisted/);
    assert.match(await gradedCard.innerText(), /Independent work/);
    assert.match(await gradedCard.innerText(), /Counts toward progress/);
    const startLabels = await frame.locator('#assessment-list .assessment-card > .learning-row button').evaluateAll((buttons) =>
      buttons.map((button) => button.getAttribute('aria-label')),
    );
    assert.deepEqual(startLabels, [
      'Start Guided practice · Binary search trees',
      'Start Timed mock · Binary search trees',
    ]);
    assert.equal(await frame.locator('#assessment-attempt').isVisible(), false);
    assert.equal(
      await page.evaluate(() => window.__bridgeCalls.some((call) => call.name === 'study_action' || call.name === 'chat_send')),
      false,
      'the clarity check must not start an assessment or send a message',
    );

    await frame.locator('#tab-chat').click();
    await frame.locator('#chat-view:not([hidden]) .chat-composer textarea').waitFor();
    await frame.locator('#chat-view:not([hidden]) .chat-body').filter({ hasText: 'Earlier course question: how do AVL rotations work?' }).waitFor();
    const returned = await embedded.evaluate(() => ({
      scrollTop: document.querySelector('.chat-body').scrollTop,
      draft: document.querySelector('.chat-composer textarea').value,
      messages: document.querySelector('.chat-body').innerText,
      course: document.querySelector('#course-switch').value,
      tab: document.querySelector('#tab-chat').getAttribute('aria-current'),
      title: document.querySelector('#location-title').textContent,
    }));
    assert.ok(returned.scrollTop > 0, `embedded scroll position was lost: ${JSON.stringify(returned)}`);
    assert.equal(returned.scrollTop, embeddedScroll.scrollTop);
    assert.equal(returned.draft, embeddedDraft);
    assert.match(returned.messages, /Earlier course question: how do AVL rotations work\?/);
    assert.match(returned.messages, /An AVL rotation restores height balance after an insertion\./);
    assert.equal(returned.course, 'cs');
    assert.equal(returned.tab, 'page');
    assert.equal(returned.title, 'Data Structures');

    await frame.locator('#course-exit').click();
    await page.waitForSelector('#course-workbench', { state: 'hidden' });
    assert.equal(await page.inputValue('#question'), originalDraft);
    assert.match(await page.innerText('#crumb'), /Data Structures\s+Binary search trees/);
    assert.equal(await page.locator('#feed').evaluate((feed) => feed.scrollTop), parentFeedScroll);
    assert.equal(await page.inputValue('[aria-label="Subtopic title"]'), 'Drafted study section');
    assert.equal(await page.inputValue('[aria-label="Subtopic body"]'), 'This text must survive every tool switch.');
    assert.match(await page.innerText('#document'), /In Binary search trees \(copy\)/);
    assert.deepEqual(errors, []);
    console.log('rede full study session, search guard, and responsive checks passed.');
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

// Course sources, citations and course-only chat, with sample content and a simulated desktop bridge.
// Sources live outside the page, so a reload behaves like restarting the app.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const path = require('node:path');

const screenshotDir = path.resolve(__dirname, '../../../docs/rede');
const copy = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));
const stamp = (n) => new Date(1766800000000 + n * 1000).toISOString();

function onlyKeys(value, allowed, label, required = allowed) {
  assert.ok(value && typeof value === 'object' && !Array.isArray(value), `${label} arguments must be an object`);
  for (const key of Object.keys(value)) assert.ok(allowed.includes(key), `unknown argument ${key} for ${label}`);
  for (const key of required) assert.ok(Object.hasOwn(value, key), `missing argument ${key} for ${label}`);
}

function mockMessage() {
  return 'A mock exam is running in Data Structures. Your study agent is back when it ends.';
}

function source(id, title, kind, text, enabled = true, revision = 1) {
  return { id, title, kind, text, enabled, revision, updatedAt: stamp(revision) };
}

const guideText =
  '## Search cost\nA balanced tree search takes O(log n) comparisons. <img src=x onerror="window.__xss=\'img\'">\n\n' +
  '## Skewed chains\nA skewed chain of nodes takes O(n) search in the worst case. <script>window.__xss=\'script\'</script>';

const db = {
  revision: 1,
  imported: true,
  root: {
    current: 't-cs',
    threads: [
      {
        id: 't-cs',
        title: 'Trees help',
        course: 'cs',
        messages: [],
        draft: '',
        mode: 'Chat',
        depthMode: 'auto',
        agent: 'Codex',
        model: 'Auto',
        effort: 'Auto',
      },
      {
        id: 't-ma',
        title: 'Series help',
        course: 'ma',
        messages: [],
        draft: '',
        mode: 'Chat',
        depthMode: 'auto',
        agent: 'Codex',
        model: 'Auto',
        effort: 'Auto',
      },
    ],
    timings: {},
  },
  studies: {},
  sources: {
    cs: [
      source('g-cs', 'Data Structures guide', 'guide', guideText, true, 1),
      source(
        'p-cs',
        '2024 past paper',
        'past_paper',
        '## Q3\nInsert 1, 2 and 3 into an empty binary tree to make a chain with O(n) search.',
        false,
        1,
      ),
    ],
    ma: [
      source(
        'n-ma',
        'Calculus notes',
        'note',
        '## Series\nA balanced tree search is not part of Calculus II. An integral of x is x squared, and a series sums terms.',
        true,
        1,
      ),
    ],
  },
  snapshots: new Map(),
  calls: [],
  pending: new Map(),
  removed: 0,
  mock: false,
  holdCited: false,
  holdChat: false,
  failCited: '',
  failRetrieve: '',
  failSources: 0,
  refuseCitation: false,
  holdRetrieve: false,
  pendingRetrieve: [],
  holdSources: false,
  pendingSources: [],
  holdAdd: false,
  pendingAdd: [],
  holdCitation: false,
  pendingCitation: [],
  failChat: '',
  chatReply: 'A general answer from the test bridge.',
  seq: 10,
};

function sectionsOf(item) {
  const sections = [];
  let heading = '';
  let lines = [];
  const flush = () => {
    const text = lines.join('\n').trim();
    if (text) sections.push({ section: heading || `Section ${sections.length + 1}`, text, position: sections.length });
    lines = [];
  };
  for (const line of String(item.text || '').split('\n')) {
    const match = /^##\s+(.*)$/.exec(line);
    if (match) {
      flush();
      heading = match[1].trim();
      continue;
    }
    if (!line.trim()) {
      flush();
      continue;
    }
    lines.push(line);
  }
  flush();
  return sections;
}

function summary(item) {
  return {
    id: item.id,
    title: item.title,
    kind: item.kind,
    enabled: item.enabled,
    revision: item.revision,
    sections: sectionsOf(item).length,
    updatedAt: item.updatedAt,
  };
}

function snapshotKey(courseId, sourceId, revision, position) {
  return `${courseId}|${sourceId}|${revision}|${position}`;
}

function passagesFor(courseId, item) {
  return sectionsOf(item).map((section) => ({
    sourceId: item.id,
    revision: item.revision,
    position: section.position,
    title: item.title,
    kind: item.kind,
    section: section.section,
    text: section.text,
    courseId,
  }));
}

function courseSources(courseId) {
  assert.ok(Object.hasOwn(db.sources, courseId), `unknown course ${courseId}`);
  return db.sources[courseId];
}

function findSource(courseId, sourceId) {
  return courseSources(courseId).find((item) => item.id === sourceId);
}

const stopWords = new Set([
  'the', 'why', 'does', 'what', 'how', 'and', 'for', 'with', 'your', 'that', 'this', 'from', 'into', 'have', 'are',
  'was', 'you', 'not', 'but', 'can', 'will', 'its', 'it', 'in', 'on', 'of', 'to', 'a', 'an', 'is', 'be', 'do', 'my',
  'me', 'we', 'they', 'at', 'by', 'or', 'as', 'if', 'so', 'than', 'then', 'when', 'which', 'where', 'who', 'all',
  'any', 'some', 'about', 'please', 'explain',
]);

function termsOf(query) {
  return [...new Set(String(query).toLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length > 1 && !stopWords.has(word)))];
}

function retrieve(courseId, query) {
  const terms = termsOf(query);
  const passages = [];
  for (const item of courseSources(courseId)) {
    if (!item.enabled) continue;
    for (const passage of passagesFor(courseId, item)) {
      const haystack = `${passage.title} ${passage.section} ${passage.text}`.toLowerCase();
      if (terms.length && terms.some((term) => haystack.includes(term))) {
        const { courseId: _, ...published } = passage;
        db.snapshots.set(snapshotKey(courseId, item.id, item.revision, passage.position), published);
        passages.push(published);
      }
    }
  }
  return { passages: passages.slice(0, 6), missing: passages.length === 0 };
}

function requireCourse(courseId) {
  assert.equal(typeof courseId, 'string');
  courseSources(courseId);
  if (db.mock) throw Error(mockMessage());
}

(async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('dialog', async (dialog) => {
      errors.push(`unexpected dialog: ${dialog.message()}`);
      await dialog.dismiss();
    });
    page.setDefaultTimeout(6000);
    await page.route('**/*', (route) => {
      const file = new URL(route.request().url());
      if (file.origin !== 'https://rede.test') return route.abort();
      return route.fulfill({ path: path.join(__dirname, '../ui', file.pathname) });
    });
    await page.exposeFunction('bridge', (name, args = {}) => {
      if (name !== 'rede_workspace_save') db.calls.push({ name, args: copy(args) }); // Autosaves can land at any moment.
      if (name === 'rede_workspace_open') {
        onlyKeys(args, ['legacy'], name);
        return { revision: db.revision, imported: true, root: copy(db.root), studies: copy(db.studies) };
      }
      if (name === 'rede_workspace_save') {
        onlyKeys(args, ['revision', 'root', 'studies', 'drafts'], name, ['revision', 'root', 'studies']);
        assert.equal(args.revision, db.revision);
        if (args.root) db.root = copy(args.root);
        if (args.studies) Object.assign(db.studies, copy(args.studies));
        for (const [id, text] of Object.entries(args.drafts || {})) {
          const thread = db.root.threads.find((item) => item.id === id);
          if (thread) thread.draft = text;
        }
        return { revision: ++db.revision };
      }
      if (name === 'list_courses') {
        return [
          { id: 'cs', title: 'Data Structures' },
          { id: 'ma', title: 'Calculus II' },
        ];
      }
      if (name === 'council_view') {
        return { lead: 'codex', checker: 'codex', agents: [{ id: 'codex', mode: 'automatic' }] };
      }
      if (name === 'rede_codex_models') return [];
      if (name === 'rede_recent_runs') return [];
      if (name === 'rede_depth_evidence') {
        onlyKeys(args, ['courseId'], name);
        requireCourse(args.courseId);
        return [];
      }
      if (name === 'disable_close_confirmation') return null;

      if (name === 'rede_sources') {
        onlyKeys(args, ['courseId'], name);
        requireCourse(args.courseId);
        if (db.failSources > 0) {
          db.failSources -= 1;
          throw Error('Course source list is temporarily unavailable.');
        }
        const result = courseSources(args.courseId).map(summary);
        if (db.holdSources) {
          db.holdSources = false;
          return new Promise((resolve) => db.pendingSources.push(() => resolve(result.map((item) => ({ ...item, enabled: false })))));
        }
        return result;
      }
      if (name === 'rede_source_add') {
        onlyKeys(args, ['courseId', 'title', 'kind', 'text'], name);
        requireCourse(args.courseId);
        assert.ok(typeof args.title === 'string' && args.title.trim().length > 0 && args.title.length <= 160);
        assert.ok(typeof args.text === 'string' && args.text.trim().length > 0 && args.text.length <= 400000);
        assert.ok(['material', 'past_paper', 'note'].includes(args.kind), `invalid kind ${args.kind}`);
        const item = source(`s-${++db.seq}`, args.title, args.kind, args.text, true, 1);
        courseSources(args.courseId).push(item);
        const result = summary(item);
        if (db.holdAdd) {
          db.holdAdd = false;
          return new Promise((resolve) => db.pendingAdd.push(() => resolve(result)));
        }
        return result;
      }
      if (name === 'rede_source_update') {
        onlyKeys(args, ['courseId', 'sourceId', 'title', 'text', 'enabled'], name, ['courseId', 'sourceId']);
        requireCourse(args.courseId);
        assert.ok('title' in args || 'text' in args || 'enabled' in args, 'update requires a field');
        const item = findSource(args.courseId, args.sourceId);
        assert.ok(item, `unknown source ${args.sourceId} in ${args.courseId}`);
        if (item.kind === 'guide') assert.ok(!('title' in args) && !('text' in args), 'guides only accept enabled');
        if ('title' in args) {
          assert.ok(typeof args.title === 'string' && args.title.trim().length > 0 && args.title.length <= 160);
        }
        if ('text' in args) {
          assert.ok(typeof args.text === 'string' && args.text.trim().length > 0 && args.text.length <= 400000);
        }
        if ('enabled' in args) assert.equal(typeof args.enabled, 'boolean');
        let changed = false;
        if ('title' in args && args.title !== item.title) {
          item.title = args.title;
          changed = true;
        }
        if ('text' in args && args.text !== item.text) {
          item.text = args.text;
          changed = true;
        }
        if ('enabled' in args) item.enabled = args.enabled;
        if (changed) {
          item.revision += 1;
          item.updatedAt = stamp(item.revision);
        }
        return summary(item);
      }
      if (name === 'rede_source_remove') {
        onlyKeys(args, ['courseId', 'sourceId'], name);
        requireCourse(args.courseId);
        const item = findSource(args.courseId, args.sourceId);
        assert.ok(item, `unknown source ${args.sourceId} in ${args.courseId}`);
        assert.notEqual(item.kind, 'guide', 'guides cannot be removed');
        db.sources[args.courseId] = courseSources(args.courseId).filter((entry) => entry.id !== args.sourceId);
        return null;
      }
      if (name === 'rede_retrieve') {
        onlyKeys(args, ['courseId', 'query', 'topic', 'sourceIds'], name, ['courseId', 'query']);
        requireCourse(args.courseId);
        assert.equal(typeof args.query, 'string');
        if ('topic' in args) assert.equal(typeof args.topic, 'string');
        if ('sourceIds' in args) {
          assert.ok(Array.isArray(args.sourceIds), 'sourceIds must be an array');
          for (const id of args.sourceIds) assert.ok(findSource(args.courseId, id), `source ${id} is not in ${args.courseId}`);
        }
        if (db.failRetrieve) {
          const message = db.failRetrieve;
          db.failRetrieve = '';
          throw Error(message);
        }
        if (db.holdRetrieve) {
          db.holdRetrieve = false;
          return new Promise((resolve) => db.pendingRetrieve.push(() => resolve(retrieve(args.courseId, args.query))));
        }
        return retrieve(args.courseId, args.query);
      }
      if (name === 'rede_cited_chat') {
        onlyKeys(
          args,
          ['requestId', 'threadId', 'includeProposals', 'agent', 'model', 'effort', 'prompt', 'history', 'courseId', 'passages', 'courseOnly'],
          name,
        );
        requireCourse(args.courseId);
        assert.equal(typeof args.requestId, 'string');
        assert.ok(args.requestId.length > 0);
        assert.equal(typeof args.agent, 'string');
        assert.ok(args.model === null || typeof args.model === 'string');
        assert.ok(['auto', 'low', 'high'].includes(args.effort), `bad effort ${args.effort}`);
        assert.equal(typeof args.prompt, 'string');
        assert.ok(args.history.length <= 32);
        for (const turn of args.history) {
          onlyKeys(turn, ['role', 'text'], 'history turn');
          assert.ok(['user', 'assistant'].includes(turn.role), 'bad history role');
          assert.equal(typeof turn.text, 'string');
        }
        assert.equal(typeof args.courseOnly, 'boolean');
        assert.ok(Array.isArray(args.passages) && args.passages.length <= 6);
        const citations = [];
        const chunks = [];
        args.passages.forEach((reference, index) => {
          onlyKeys(reference, ['sourceId', 'revision', 'position'], 'passage reference');
          const snap = db.snapshots.get(snapshotKey(args.courseId, reference.sourceId, reference.revision, reference.position));
          assert.ok(snap, `reference ${JSON.stringify(reference)} was not retrieved for ${args.courseId}`);
          assert.ok(findSource(args.courseId, reference.sourceId), `source ${reference.sourceId} is not in ${args.courseId}`);
          const label = `S${index + 1}`;
          citations.push({
            label,
            sourceId: snap.sourceId,
            revision: snap.revision,
            position: snap.position,
            title: snap.title,
            section: snap.section,
          });
          chunks.push(`${snap.section}: ${snap.text} [${label}].`);
        });
        if (db.failCited) {
          const message = db.failCited;
          db.failCited = '';
          throw Error(message);
        }
        if (db.holdCited) {
          db.holdCited = false;
          return new Promise((resolve, reject) => {
            db.pending.set(args.requestId, {
              reject,
              resolve: () => resolve({ text: chunks.join('\n\n'), citations, removed: db.removed || 0 }),
            });
          });
        }
        return { text: chunks.join('\n\n'), citations, removed: db.removed || 0 };
      }
      if (name === 'rede_chat') {
        onlyKeys(args, ['requestId', 'threadId', 'includeProposals', 'agent', 'model', 'effort', 'prompt', 'history'], name);
        assert.equal(typeof args.requestId, 'string');
        assert.equal(typeof args.agent, 'string');
        assert.ok(args.model === null || typeof args.model === 'string');
        assert.ok(['auto', 'low', 'high'].includes(args.effort));
        assert.equal(typeof args.prompt, 'string');
        assert.ok(Array.isArray(args.history) && args.history.length <= 32);
        for (const turn of args.history) {
          onlyKeys(turn, ['role', 'text'], 'history turn');
          assert.ok(['user', 'assistant'].includes(turn.role));
          assert.equal(typeof turn.text, 'string');
        }
        if (db.mock) throw Error(mockMessage());
        if (db.failChat) {
          const message = db.failChat;
          db.failChat = '';
          throw Error(message);
        }
        if (db.holdChat) {
          db.holdChat = false;
          return new Promise((resolve, reject) => {
            db.pending.set(args.requestId, {
              reject,
              resolve: () => resolve(db.chatReply),
            });
          });
        }
        return db.chatReply;
      }
      if (name === 'rede_cancel') {
        onlyKeys(args, ['requestId'], name);
        const pending = db.pending.get(args.requestId);
        if (!pending) return false;
        db.pending.delete(args.requestId);
        pending.reject(Error('Request cancelled.'));
        return true;
      }
      if (name === 'rede_citation_open') {
        onlyKeys(args, ['courseId', 'sourceId', 'revision', 'position'], name);
        requireCourse(args.courseId);
        const citationResult = () => {
          if (db.refuseCitation) {
            db.refuseCitation = false;
            throw Error('A selected passage is disabled, outdated, removed or belongs to another course.');
          }
        const snap = db.snapshots.get(snapshotKey(args.courseId, args.sourceId, args.revision, args.position));
        const item = findSource(args.courseId, args.sourceId);
        if (!item) {
          return {
            status: 'removed',
            title: snap?.title || '',
            section: snap?.section || '',
            text: null,
          };
        }
        if (item.revision !== args.revision) {
          return {
            status: 'changed',
            title: snap?.title || item.title,
            section: snap?.section || '',
            text: snap?.text ?? null,
          };
        }
        const current = passagesFor(args.courseId, item).find((entry) => entry.position === args.position);
        if (!current || (snap && current.text !== snap.text)) {
          return {
            status: 'changed',
            title: snap?.title || item.title,
            section: snap?.section || current?.section || '',
            text: snap?.text ?? null,
          };
        }
        return { status: 'current', title: item.title, section: current.section, text: current.text };
        };
        if (db.holdCitation) {
          db.holdCitation = false;
          return new Promise((resolve, reject) => db.pendingCitation.push(() => {
            try { resolve(citationResult()); } catch (error) { reject(error); }
          }));
        }
        return citationResult();
      }
      throw Error(`Unexpected bridge command: ${name}`);
    });
    await page.exposeFunction('releaseRetrieve', () => db.pendingRetrieve.shift()?.());
    await page.exposeFunction('releaseSources', () => db.pendingSources.shift()?.());
    await page.exposeFunction('releaseAdd', () => db.pendingAdd.shift()?.());
    await page.exposeFunction('releaseCitation', () => db.pendingCitation.shift()?.());
    await page.exposeFunction('releaseCited', () => {
      const entry = [...db.pending.entries()][0];
      if (!entry) return;
      db.pending.delete(entry[0]);
      entry[1].resolve();
    });
    await page.addInitScript(() => {
      window.__TAURI__ = { core: { invoke: (name, args) => window.bridge(name, args) } };
    });

    const callNames = (since = 0) => db.calls.slice(since).map((call) => call.name);
    const flush = () => page.evaluate(() => window.redeStorage.flush());
    const rootNow = async () => {
      await flush();
      return copy(db.root);
    };
    const start = async () => {
      await page.goto('https://rede.test/rede.html');
      await page.waitForSelector('#shell:not([inert])');
      await page.waitForSelector('#source-strip:not([hidden])');
    };
    const waitControl = (pressed) =>
      page.waitForFunction((value) => document.querySelector('#source-toggle')?.getAttribute('aria-pressed') === value, pressed);

    db.holdSources = true;
    await start();
    await waitControl('false');
    // The list turns out to leave sources off, so the send would continue as ordinary chat with the old question.
    await page.selectOption('#chat-role', 'Tutor');
    await page.fill('#question', 'Question while sources load');
    await page.keyboard.press('Enter');
    while (!db.pendingSources.length) await new Promise((resolve) => setTimeout(resolve, 10));
    await page.fill('#question', 'Edited while sources load');
    await page.evaluate(() => window.releaseSources());
    await page.waitForTimeout(100);
    assert.equal(db.calls.some((call) => ['rede_retrieve', 'rede_chat', 'rede_cited_chat'].includes(call.name)), false);
    assert.equal(await page.inputValue('#question'), 'Edited while sources load');
    await page.selectOption('#chat-role', 'Chat');
    await page.fill('#question', '');
    await flush();
    await page.reload();
    await page.waitForSelector('#shell:not([inert])');
    await waitControl('false');
    await page.waitForFunction(() => document.querySelector('#source-manage').textContent === 'Sources (2)');

    // 1. Sources panel: list kinds and switches, add pasted text and a file, edit, confirm remove.
    await page.click('#new');
    await page.waitForFunction(() => document.querySelector('#source-strip').hidden === true);
    await page.click('[data-thread=t-cs]');
    await page.waitForSelector('#source-strip:not([hidden])');
    await page.focus('#source-manage');
    await page.keyboard.press('Enter');
    await page.waitForSelector('#sources-panel:not([hidden])');
    await page.waitForFunction(() => document.querySelectorAll('#sources-panel .rd-source').length === 2);
    const panelText = await page.innerText('#sources-panel');
    assert.match(panelText, /Text is stored on this computer/);
    assert.match(panelText, /selected agent’s provider/);
    assert.match(panelText, /Study guide/);
    assert.match(panelText, /Past paper/);
    assert.doesNotMatch(panelText, /Calculus notes/);
    const guideItem = page.locator('#sources-panel .rd-source[data-source="g-cs"]');
    assert.equal(await guideItem.locator('[data-edit]').count(), 0);
    assert.equal(await guideItem.locator('[data-remove]').count(), 0);
    assert.equal(await guideItem.locator('[data-source-toggle]').isChecked(), true);
    const pastItem = page.locator('#sources-panel .rd-source[data-source="p-cs"]');
    assert.equal(await pastItem.locator('[data-edit]').count(), 1);
    assert.equal(await pastItem.locator('[data-remove]').count(), 1);
    assert.equal(await pastItem.locator('[data-source-toggle]').isChecked(), false);
    await pastItem.locator('[data-source-toggle]').check();
    await page.waitForFunction(() => document.querySelector('.rd-source[data-source="p-cs"] .rd-switch span').textContent === 'On');
    assert.equal(findSource('cs', 'p-cs').enabled, true);
    // Switch the guide off and back on with the keyboard.
    await guideItem.locator('[data-source-toggle]').focus();
    await page.keyboard.press('Space');
    await page.waitForFunction(() => document.querySelector('.rd-source[data-source="g-cs"] .rd-switch span').textContent === 'Off');
    assert.equal(findSource('cs', 'g-cs').enabled, false);
    assert.equal(await page.evaluate(() => document.activeElement.matches(':focus-visible')), true);
    assert.notEqual(
      await guideItem.locator('[data-source-toggle]').evaluate((node) => getComputedStyle(node).outlineStyle),
      'none',
    );
    await page.keyboard.press('Space');
    await page.waitForFunction(() => document.querySelector('.rd-source[data-source="g-cs"] .rd-switch span').textContent === 'On');
    assert.equal(findSource('cs', 'g-cs').enabled, true);

    // The add form draft survives Escape and reopening the same course panel.
    await page.fill('.rd-add-form input[name=title]', 'Unsubmitted source');
    await page.selectOption('.rd-add-form select[name=kind]', 'note');
    await page.fill('.rd-add-form textarea[name=text]', 'Draft text stays in this course.');
    await page.keyboard.press('Escape');
    await page.waitForSelector('#sources-panel', { state: 'hidden' });
    assert.equal(await page.evaluate(() => document.activeElement.id), 'source-manage');
    await page.keyboard.press('Enter');
    await page.waitForSelector('#sources-panel:not([hidden])');
    assert.equal(await page.inputValue('.rd-add-form input[name=title]'), 'Unsubmitted source');
    assert.equal(await page.inputValue('.rd-add-form select[name=kind]'), 'note');
    assert.equal(await page.inputValue('.rd-add-form textarea[name=text]'), 'Draft text stays in this course.');
    await page.fill('.rd-add-form input[name=title]', '');
    await page.selectOption('.rd-add-form select[name=kind]', 'material');
    await page.fill('.rd-add-form textarea[name=text]', '');

    const htmlTitle = '<b>Lecture 4</b> <img src=x onerror="window.__xss=1">';
    const htmlText = '## Heap order\nA heap keeps the smallest key at the root. <script>window.__xss=2</script>';
    await page.fill('.rd-add-form input[name=title]', htmlTitle);
    await page.selectOption('.rd-add-form select[name=kind]', 'material');
    await page.fill('.rd-add-form textarea[name=text]', htmlText);
    let callStart = db.calls.length;
    await page.click('.rd-add-form button[type=submit]');
    await page.waitForFunction(() => [...document.querySelectorAll('#sources-panel .rd-source-title')].some((el) => el.textContent.includes('Lecture 4')));
    let added = db.calls.slice(callStart).find((call) => call.name === 'rede_source_add');
    assert.deepEqual(added.args, { courseId: 'cs', title: htmlTitle, kind: 'material', text: htmlText });
    const lecture = db.sources.cs.find((item) => item.title === htmlTitle);
    assert.ok(lecture, 'the pasted source was not added to the course');
    assert.deepEqual(lecture, { ...lecture, kind: 'material', text: htmlText, enabled: true });
    assert.equal(await page.locator('#sources-panel img, #sources-panel script, #sources-panel b').count(), 0);
    assert.match(await page.innerText('#sources-panel'), /<b>Lecture 4<\/b> <img src=x onerror=/);
    assert.equal(await page.evaluate(() => window.__xss), undefined);

    // Add from a .md file; the title comes from the file name when empty.
    await page.setInputFiles('.rd-add-form .rd-file-input', {
      name: 'week5.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from('## File section\nFile text about priority queues.', 'utf8'),
    });
    await page.waitForFunction(() => document.querySelector('.rd-add-form textarea[name=text]').value.includes('priority queues'));
    assert.equal(await page.inputValue('.rd-add-form input[name=title]'), 'week5');
    await page.selectOption('.rd-add-form select[name=kind]', 'note');
    callStart = db.calls.length;
    await page.click('.rd-add-form button[type=submit]');
    await page.waitForFunction(() => [...document.querySelectorAll('#sources-panel .rd-source-title')].some((el) => el.textContent === 'week5'));
    added = db.calls.slice(callStart).find((call) => call.name === 'rede_source_add');
    assert.deepEqual(added.args, {
      courseId: 'cs',
      title: 'week5',
      kind: 'note',
      text: '## File section\nFile text about priority queues.',
    });
    const week5 = db.sources.cs.find((item) => item.title === 'week5');
    assert.ok(week5, 'the file source was not added');

    // A delayed add from Data Structures updates that course after the panel moves to Calculus II.
    db.holdAdd = true;
    await page.fill('.rd-add-form input[name=title]', 'Delayed Data Structures source');
    await page.selectOption('.rd-add-form select[name=kind]', 'material');
    await page.fill('.rd-add-form textarea[name=text]', 'Text for Data Structures.');
    await page.click('.rd-add-form button[type=submit]');
    while (!db.calls.some((call) => call.name === 'rede_source_add' && call.args.title === 'Delayed Data Structures source')) await new Promise((resolve) => setTimeout(resolve, 10));
    await page.click('[data-thread=t-ma]');
    await page.waitForFunction(() => document.querySelector('#crumb').textContent.includes('Series help'));
    await page.click('#source-manage');
    await page.waitForSelector('#sources-panel:not([hidden])');
    await page.waitForFunction(() => document.querySelectorAll('#sources-panel .rd-source').length === 1);
    await page.evaluate(() => window.releaseAdd());
    await page.waitForTimeout(30);
    assert.equal((await page.locator('#sources-panel').innerText()).includes('Delayed Data Structures source'), false);
    await page.click('#source-manage');
    await page.click('[data-thread=t-cs]');
    await page.waitForFunction(() => document.querySelector('#crumb').textContent.includes('Trees help'));
    await page.click('#source-manage');
    await page.waitForSelector('#sources-panel:not([hidden])');
    await page.waitForFunction(() => [...document.querySelectorAll('#sources-panel .rd-source-title')].some((el) => el.textContent === 'Delayed Data Structures source'));
    db.sources.cs = db.sources.cs.filter((item) => item.title !== 'Delayed Data Structures source');

    // Edit changes the title only, then another edit replaces the text.
    await page.locator(`#sources-panel .rd-source[data-source="${lecture.id}"] [data-edit]`).click();
    await page.waitForSelector(`#sources-panel .rd-edit-form[data-edit-form="${lecture.id}"]`);
    assert.equal(await page.inputValue(`#sources-panel .rd-edit-form input[name=title]`), htmlTitle);
    await page.fill(`#sources-panel .rd-edit-form input[name=title]`, '<b>Lecture 4 edited</b>');
    callStart = db.calls.length;
    await page.click(`#sources-panel .rd-edit-form[data-edit-form="${lecture.id}"] button[type=submit]`);
    await page.waitForFunction(() => [...document.querySelectorAll('#sources-panel .rd-source-title')].some((el) => el.textContent === '<b>Lecture 4 edited</b>'));
    let updated = db.calls.slice(callStart).find((call) => call.name === 'rede_source_update');
    assert.deepEqual(updated.args, { courseId: 'cs', sourceId: lecture.id, title: '<b>Lecture 4 edited</b>' });
    assert.equal(findSource('cs', lecture.id).text, htmlText);
    assert.equal(findSource('cs', lecture.id).revision, 2);

    await page.locator(`#sources-panel .rd-source[data-source="${week5.id}"] [data-edit]`).click();
    await page.waitForSelector(`#sources-panel .rd-edit-form[data-edit-form="${week5.id}"]`);
    const replacement = '## File section\nReplacement file text about heaps.';
    await page.fill(`#sources-panel .rd-edit-form[data-edit-form="${week5.id}"] textarea[name=text]`, replacement);
    callStart = db.calls.length;
    await page.click(`#sources-panel .rd-edit-form[data-edit-form="${week5.id}"] button[type=submit]`);
    await page.waitForFunction(() => !document.querySelector('.rd-edit-form'));
    updated = db.calls.slice(callStart).find((call) => call.name === 'rede_source_update');
    assert.deepEqual(updated.args, { courseId: 'cs', sourceId: week5.id, title: 'week5', text: replacement });
    assert.equal(findSource('cs', week5.id).text, replacement);
    assert.equal(findSource('cs', week5.id).revision, 2);

    // Remove asks inside the app; Cancel keeps it, Remove deletes it.
    const weekItem = page.locator(`#sources-panel .rd-source[data-source="${week5.id}"]`);
    await weekItem.locator('[data-remove]').click();
    await page.waitForSelector(`#sources-panel .rd-source[data-source="${week5.id}"] .rd-confirm`);
    assert.match(await page.innerText(`#sources-panel .rd-source[data-source="${week5.id}"] .rd-confirm`), /Remove “week5”/);
    assert.ok(findSource('cs', week5.id));
    await page.click(`#sources-panel .rd-source[data-source="${week5.id}"] [data-remove-cancel]`);
    await page.waitForFunction(() => !document.querySelector('.rd-confirm'));
    assert.ok(findSource('cs', week5.id));
    await weekItem.locator('[data-remove]').click();
    callStart = db.calls.length;
    await page.click(`#sources-panel .rd-source[data-source="${week5.id}"] [data-remove-confirm]`);
    await page.waitForFunction((id) => !document.querySelector(`#sources-panel .rd-source[data-source="${id}"]`), week5.id);
    const removedCall = db.calls.slice(callStart).find((call) => call.name === 'rede_source_remove');
    assert.deepEqual(removedCall.args, { courseId: 'cs', sourceId: week5.id });
    assert.equal(findSource('cs', week5.id), undefined);
    await page.click('#sources-panel [data-panel-close]');
    await page.waitForSelector('#sources-panel', { state: 'hidden' });

    // 2. Composer control: Chat off by default, Tutor on with enabled sources, remembered per thread.
    assert.equal(await page.getAttribute('#source-toggle', 'aria-pressed'), 'false');
    await page.selectOption('#chat-role', 'Tutor');
    await waitControl('true');
    assert.equal(await page.isVisible('#source-only'), true);
    await page.selectOption('#chat-role', 'Chat');
    await waitControl('false');
    await page.focus('#source-toggle');
    await page.keyboard.press('Space');
    await waitControl('true');
    await page.check('#source-only-toggle');
    await page.click('[data-thread=t-ma]');
    await page.waitForFunction(() => document.querySelector('#crumb').textContent.includes('Series help'));
    await page.waitForFunction(() => document.querySelector('#source-manage').textContent === 'Sources (1)');
    await waitControl('false');
    assert.equal(await page.isVisible('#source-only'), false);
    await page.selectOption('#chat-role', 'Tutor');
    await waitControl('true');
    await page.selectOption('#chat-role', 'Chat');
    await waitControl('false');
    await page.click('[data-thread=t-cs]');
    await page.waitForFunction(() => document.querySelector('#crumb').textContent.includes('Trees help'));
    await waitControl('true');
    assert.equal(await page.isChecked('#source-only-toggle'), true);
    await flush();
    let root = copy(db.root);
    let csThread = root.threads.find((thread) => thread.id === 't-cs');
    let maThread = root.threads.find((thread) => thread.id === 't-ma');
    assert.equal(csThread.sourceChoice, true);
    assert.equal(csThread.courseOnly, true);
    assert.equal(maThread.sourceChoice, undefined);
    assert.equal(maThread.courseOnly, undefined);
    await page.reload();
    await page.waitForSelector('#shell:not([inert])');
    await page.waitForSelector('#source-strip:not([hidden])');
    await page.waitForFunction(() => document.querySelector('#source-manage').textContent === 'Sources (3)');
    await waitControl('true');
    assert.equal(await page.isChecked('#source-only-toggle'), true);
    await page.uncheck('#source-only-toggle');

    // 3. With sources on, retrieve first, review the excerpts and send only references.
    db.calls.length = 0;
    const citedPrompt = 'Why does a balanced tree search take O(log n)?';
    const beforeMessages = await page.locator('#messages > *').count();
    await page.fill('#question', citedPrompt);
    await page.keyboard.press('Enter');
    await page.waitForSelector('#source-review .rd-review');
    assert.deepEqual(callNames(), ['rede_retrieve']);
    assert.deepEqual(db.calls.find((call) => call.name === 'rede_retrieve').args, { courseId: 'cs', query: citedPrompt });
    assert.equal(await page.getAttribute('#rd-review-toggle', 'aria-expanded'), 'false');
    assert.equal(await page.isVisible('#rd-review-body'), false);
    assert.match(await page.innerText('#rd-review-toggle'), /3 excerpts for Codex/);
    assert.equal(await page.locator('#messages > *').count(), beforeMessages);
    assert.equal(await page.inputValue('#question'), citedPrompt);
    await page.focus('#rd-review-toggle');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelector('#rd-review-toggle').getAttribute('aria-expanded') === 'true');
    assert.equal(await page.isVisible('#rd-review-body'), true);
    const reviewText = await page.innerText('#rd-review-body');
    assert.match(reviewText, /sent to Codex/);
    assert.match(reviewText, /Data Structures guide/);
    assert.match(reviewText, /2024 past paper/);
    assert.match(reviewText, /Skewed chains/);
    assert.match(reviewText, /<img src=x onerror=/);
    assert.doesNotMatch(reviewText, /Calculus notes/);
    assert.equal(await page.locator('#source-review img, #source-review script').count(), 0);
    assert.equal(await page.evaluate(() => window.__xss), undefined);
    assert.equal(await page.locator('#rd-review-body [data-passage]').count(), 3);
    // Leave the skewed-chain excerpt out with the keyboard.
    await page.locator('#rd-review-body [data-passage="1"]').focus();
    await page.keyboard.press('Space');
    await page.waitForFunction(() => document.querySelector('#rd-review-toggle').textContent.includes('2 of 3 excerpts for Codex'));
    db.removed = 1;
    db.calls.length = 0;
    await page.focus('#rd-review-send');
    await page.keyboard.press('Enter');
    await page.waitForSelector('#messages .rd-cite');
    const citedCall = db.calls.find((call) => call.name === 'rede_cited_chat');
    assert.ok(citedCall, 'rede_cited_chat was not called');
    assert.deepEqual(Object.keys(citedCall.args).sort(), [
      'agent', 'courseId', 'courseOnly', 'effort', 'history', 'includeProposals', 'model', 'passages', 'prompt', 'requestId', 'threadId',
    ]);
    assert.deepEqual(citedCall.args.passages, [
      { sourceId: 'g-cs', revision: 1, position: 0 },
      { sourceId: 'p-cs', revision: 1, position: 0 },
    ]);
    assert.equal(citedCall.args.courseId, 'cs');
    assert.equal(citedCall.args.agent, 'codex');
    assert.equal(citedCall.args.model, null);
    assert.equal(citedCall.args.effort, 'auto');
    assert.equal(citedCall.args.courseOnly, false);
    assert.match(citedCall.args.prompt, /balanced tree search/);
    assert.equal(JSON.stringify(citedCall.args.passages).includes('balanced'), false);
    assert.equal(await page.locator('#messages .rd-cite').count(), 2);
    assert.equal(await page.locator('#messages .rd-cite[data-cite="S1"]').innerText(), '[S1]');
    assert.equal(await page.locator('#messages .rd-cite[data-cite="S2"]').innerText(), '[S2]');
    assert.match(await page.innerText('#messages .rd-unverified'), /Some citations could not be verified/);
    assert.equal(await page.locator('#messages img, #messages script').count(), 0);
    assert.equal(await page.evaluate(() => window.__xss), undefined);
    root = await rootNow();
    csThread = root.threads.find((thread) => thread.id === 't-cs');
    const citedReply = csThread.messages.at(-1);
    assert.equal(citedReply.citations.length, 2);
    assert.deepEqual(citedReply.citations.map((item) => item.label), ['S1', 'S2']);
    assert.equal(citedReply.removed, 1);
    assert.equal(citedReply.courseId, 'cs');
    const textOnlyCites = await page.evaluate(() => {
      const html = window.redeSources.renderReply({
        text: '[S1, S2] `[S1]` and $x^2$\n\n```\n[S1]\n```\n\n[S9] <span title="[S1]">plain</span>',
        citations: [{ label: 'S1' }, { label: 'S2' }],
      }, 77);
      const root = document.createElement('div');
      root.innerHTML = html;
      return {
        count: root.querySelectorAll('button.rd-cite').length,
        inCode: root.querySelector('code .rd-cite, pre .rd-cite') !== null,
        unknown: root.textContent.includes('[S9]'),
        htmlText: root.textContent.includes('<span title="[S1]">plain</span>'),
        maths: root.querySelector('[data-math="x^2"]') !== null,
      };
    });
    // S1, S2, and the [S1] a learner can read inside escaped HTML; never the ones in code.
    assert.deepEqual(textOnlyCites, { count: 3, inCode: false, unknown: true, htmlText: true, maths: true });
    db.removed = 0;

    // When sources are off, sending uses ordinary chat with no retrieval.
    await page.click('#source-toggle');
    await waitControl('false');
    db.calls.length = 0;
    await page.fill('#question', 'Plain question without sources');
    await page.click('#send');
    await page.waitForFunction(() =>
      [...document.querySelectorAll('#messages .answer')].some((el) => el.textContent.includes('A general answer from the test bridge.')),
    );
    assert.deepEqual(callNames(), ['rede_chat']);
    assert.deepEqual(Object.keys(db.calls[0].args).sort(), ['agent', 'effort', 'history', 'includeProposals', 'model', 'prompt', 'requestId', 'threadId']);
    assert.equal(db.calls[0].args.prompt, 'Plain question without sources');
    assert.equal(await page.inputValue('#question'), '');
    await page.click('#source-toggle');
    await waitControl('true');

    // 4. Missing sources: general answer labeled when not course-only; course-only never calls the model.
    db.calls.length = 0;
    await page.fill('#question', 'quantum bananas zzz');
    await page.click('#send');
    await page.waitForFunction(() => document.querySelectorAll('#messages .rd-general').length === 1);
    assert.deepEqual(callNames(), ['rede_retrieve', 'rede_chat']);
    assert.equal(callNames().includes('rede_cited_chat'), false);
    assert.match(await page.innerText('#messages .rd-general'), /^General answer, not from your course sources$/);
    assert.equal(await page.inputValue('#question'), '');
    root = await rootNow();
    assert.equal(root.threads.find((thread) => thread.id === 't-cs').messages.at(-1).general, true);

    await page.check('#source-only-toggle');
    db.calls.length = 0;
    const missingPrompt = 'quantum bananas only';
    await page.fill('#question', missingPrompt);
    await page.click('#send');
    await page.waitForSelector('#source-review .rd-missing');
    assert.deepEqual(callNames(), ['rede_retrieve']);
    assert.match(await page.innerText('#source-review .rd-missing'), /Nothing was found in your course sources/);
    assert.equal(await page.locator('[data-missing-action="add"]').count(), 1);
    assert.equal(await page.locator('[data-missing-action="general"]').count(), 1);
    assert.equal(await page.inputValue('#question'), missingPrompt);
    await page.click('[data-missing-action="add"]');
    await page.waitForSelector('#sources-panel:not([hidden])');
    assert.equal(await page.evaluate(() => document.activeElement.name), 'title');
    await page.click('#sources-panel [data-panel-close]');
    assert.equal(await page.inputValue('#question'), missingPrompt);
    db.calls.length = 0;
    await page.click('#send');
    await page.waitForSelector('#source-review .rd-missing');
    await page.click('[data-missing-action="general"]');
    await page.waitForFunction(() => document.querySelectorAll('#messages .rd-general').length === 2);
    assert.deepEqual(callNames(), ['rede_retrieve', 'rede_chat']);
    assert.equal(await page.inputValue('#question'), '');
    await page.uncheck('#source-only-toggle');

    // A failed source-list load preserves the question and retries without sending it to a model.
    db.failSources = 2;
    db.calls.length = 0;
    await page.reload();
    await page.waitForSelector('#source-strip:not([hidden])');
    await waitControl('true');
    await page.waitForTimeout(50);
    await page.fill('#question', 'Retry: why does a balanced tree search take O(log n)?');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => [...document.querySelectorAll('#messages .answer')].some((el) => el.textContent.includes('temporarily unavailable')));
    assert.equal(await page.inputValue('#question'), 'Retry: why does a balanced tree search take O(log n)?');
    const sourceCalls = () => callNames().filter((name) => /^rede_(sources|retrieve|chat|cited_chat)$/.test(name));
    assert.deepEqual(sourceCalls(), ['rede_sources', 'rede_sources']);
    await page.keyboard.press('Enter');
    await page.waitForSelector('#rd-review-send');
    assert.deepEqual(sourceCalls(), ['rede_sources', 'rede_sources', 'rede_sources', 'rede_retrieve']);
    assert.equal(await page.inputValue('#question'), 'Retry: why does a balanced tree search take O(log n)?');
    await page.click('#rd-review-cancel');

    // 5. Citations open the passage; saved citations survive a restart; changed and removed sources are explained.
    await flush();
    await page.reload();
    await page.waitForSelector('#shell:not([inert])');
    await page.waitForSelector('#source-strip:not([hidden])');
    await waitControl('true');
    await page.waitForSelector('#messages .rd-cite[data-cite="S1"]');
    assert.match(await page.innerText('#messages .rd-unverified'), /Some citations could not be verified/);
    db.holdCitation = true;
    await page.click('#messages .rd-cite[data-cite="S1"]');
    while (!db.calls.some((call) => call.name === 'rede_citation_open')) await new Promise((resolve) => setTimeout(resolve, 10));
    await page.click('#messages .rd-cite[data-cite="S2"]');
    await page.waitForFunction(() => document.querySelector('#messages .rd-cite-panel')?.textContent.includes('2024 past paper'));
    await page.evaluate(() => window.releaseCitation());
    await page.waitForTimeout(30);
    assert.match(await page.innerText('#messages .rd-cite-panel:not([hidden])'), /2024 past paper/);
    db.calls.length = 0;
    await page.focus('#messages .rd-cite[data-cite="S1"]');
    await page.keyboard.press('Enter');
    await page.waitForSelector('#messages .rd-cite-panel:not([hidden])');
    const openCall = db.calls.find((call) => call.name === 'rede_citation_open');
    assert.deepEqual(openCall.args, { courseId: 'cs', sourceId: 'g-cs', revision: 1, position: 0 });
    let citeText = await page.innerText('#messages .rd-cite-panel:not([hidden])');
    assert.match(citeText, /Search cost/);
    assert.match(citeText, /balanced tree search takes O\(log n\)/);
    assert.match(citeText, /<img src=x onerror=/);
    assert.equal(await page.locator('#messages .rd-cite-panel img, #messages .rd-cite-panel script').count(), 0);
    assert.equal(await page.evaluate(() => window.__xss), undefined);

    await page.focus('#messages .rd-cite[data-cite="S1"]');
    await page.keyboard.press('Enter');
    db.refuseCitation = true;
    await page.focus('#messages .rd-cite[data-cite="S1"]');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelector('#messages .rd-cite-panel')?.textContent.includes('outdated'));

    // 6. Cancelling, cited errors and the graded mock lock behave like normal chat.
    await page.focus('#messages .rd-cite[data-cite="S1"]');
    await page.keyboard.press('Enter');
    // A cited send in one chat does not block an ordinary send in another chat.
    db.holdCited = true;
    await page.fill('#question', 'Why is balanced tree search fast?');
    await page.click('#send');
    await page.waitForSelector('#rd-review-send');
    await page.click('#rd-review-send');
    while (![...db.pending.values()].length) await new Promise((resolve) => setTimeout(resolve, 10));
    await page.click('[data-thread=t-ma]');
    await page.waitForFunction(() => document.querySelector('#crumb').textContent.includes('Series help'));
    await page.fill('#question', 'Another chat can still send');
    await page.click('#send');
    await page.waitForFunction(() => [...document.querySelectorAll('#messages .answer')].some((el) => el.textContent.includes('A general answer from the test bridge.')));
    assert.ok(db.calls.some((call) => call.name === 'rede_chat' && call.args.prompt === 'Another chat can still send'));
    await page.evaluate(() => window.releaseCited());
    await page.click('[data-thread=t-cs]');
    await page.waitForFunction(() => document.querySelector('#crumb').textContent.includes('Trees help'));
    // Cancel a cited request from Activity.
    db.holdCited = true;
    await page.fill('#question', 'Explain balanced tree search');
    await page.click('#send');
    await page.waitForSelector('#rd-review-send');
    await page.click('#rd-review-send');
    await page.waitForSelector('#messages #job');
    await page.click('#activity');
    await page.waitForSelector('#jobs [data-cancel]');
    await page.click('#jobs [data-cancel]');
    await page.waitForFunction(() =>
      [...document.querySelectorAll('#messages .answer')].some((el) => el.textContent.includes('Request cancelled.')),
    );
    await page.click('#modal header button');
    await page.waitForSelector('#modal', { state: 'hidden' });
    assert.equal(await page.inputValue('#question'), 'Explain balanced tree search');
    root = await rootNow();
    csThread = root.threads.find((thread) => thread.id === 't-cs');
    const cancelledReply = csThread.messages.at(-1);
    assert.equal(cancelledReply.error, true);
    assert.match(cancelledReply.text, /cancelled/i);
    assert.equal(root.jobs.some((job) => job.cancelled && job.end), true);

    // A cited-chat failure shows an error reply and restores the draft.
    db.failCited = 'Course sources are unavailable right now.';
    await page.fill('#question', 'Explain balanced tree search again');
    await page.click('#send');
    await page.waitForSelector('#rd-review-send');
    await page.click('#rd-review-send');
    await page.waitForFunction(() =>
      [...document.querySelectorAll('#messages .answer')].some((el) => el.textContent.includes('Course sources are unavailable right now.')),
    );
    assert.equal(await page.inputValue('#question'), 'Explain balanced tree search again');
    root = await rootNow();
    csThread = root.threads.find((thread) => thread.id === 't-cs');
    assert.equal(csThread.messages.at(-1).error, true);

    // Retrying a failed cited reply retrieves sources again and keeps a different draft.
    await page.fill('#question', 'A different source draft');
    db.calls.length = 0;
    await page.locator('#messages [data-try-again]').last().click();
    await page.waitForSelector('#rd-review-send');
    assert.deepEqual(callNames(), ['rede_retrieve']);
    await page.evaluate(() => window.redeStorage.flush());
    root = await rootNow();
    assert.equal(root.threads.find((thread) => thread.id === 't-cs').messages.at(-1).error, true);
    await page.locator('#messages [data-try-again]').last().click();
    assert.deepEqual(callNames(), ['rede_retrieve']);
    await page.click('#rd-review-cancel');
    root = await rootNow();
    csThread = root.threads.find((thread) => thread.id === 't-cs');
    assert.equal(csThread.messages.filter((message) => message.role === 'user' && message.text === 'Explain balanced tree search again').length, 1);
    await page.locator('#messages [data-try-again]').last().click();
    await page.waitForSelector('#rd-review-send');
    await page.click('#rd-review-send');
    await page.waitForFunction(() => !document.querySelector('#rd-review-send'));
    await page.waitForFunction(() => {
      const answers = document.querySelectorAll('#messages .answer');
      return answers.length && !answers[answers.length - 1].querySelector('.speaker small')?.textContent.includes('Failed') && !document.querySelector('#job');
    });
    assert.equal(await page.inputValue('#question'), 'A different source draft');
    root = await rootNow();
    csThread = root.threads.find((thread) => thread.id === 't-cs');
    assert.equal(csThread.messages.filter((message) => message.role === 'user' && message.text === 'Explain balanced tree search again').length, 1);
    const citedRetry = db.calls.find((call) => call.name === 'rede_cited_chat');
    assert.ok(citedRetry);
    assert.ok(!citedRetry.args.history.some((message) => message.text === 'Explain balanced tree search again'));

    // The graded mock message comes back from retrieval and from normal chat the same way.
    db.mock = true;
    db.calls.length = 0;
    await page.fill('#question', 'Mock retrieval check');
    await page.click('#send');
    await page.waitForFunction((message) =>
      [...document.querySelectorAll('#messages .answer')].some((el) => el.textContent.includes(message)),
    mockMessage());
    assert.deepEqual(callNames(), ['rede_retrieve']);
    assert.equal(await page.inputValue('#question'), 'Mock retrieval check');
    await page.click('#source-toggle');
    await waitControl('false');
    db.calls.length = 0;
    await page.fill('#question', 'Mock normal check');
    await page.click('#send');
    await page.waitForFunction((message) =>
      [...document.querySelectorAll('#messages .answer')].filter((el) => el.textContent.includes(message)).length >= 2,
    mockMessage());
    assert.deepEqual(callNames(), ['rede_chat']);
    assert.equal(await page.inputValue('#question'), 'Mock normal check');
    db.mock = false;
    await page.click('#source-toggle');
    await waitControl('true');

    // Normal chat cancellation uses the same error reply and draft restore.
    db.holdChat = true;
    await page.click('#source-toggle');
    await waitControl('false');
    await page.fill('#question', 'Cancel normal chat too');
    await page.click('#send');
    await page.waitForSelector('#messages #job');
    await page.click('#activity');
    await page.waitForSelector('#jobs [data-cancel]');
    await page.click('#jobs [data-cancel]');
    await page.waitForFunction(() =>
      [...document.querySelectorAll('#messages .answer')].filter((el) => el.textContent.includes('Request cancelled.')).length >= 2,
    );
    await page.click('#modal header button');
    await page.waitForSelector('#modal', { state: 'hidden' });
    assert.equal(await page.inputValue('#question'), 'Cancel normal chat too');
    await page.click('#source-toggle');
    await waitControl('true');

    // Changed and removed sources never silently point at different text.
    const guide = findSource('cs', 'g-cs');
    guide.text = '## Search cost\nThis text changed after the reply.';
    guide.revision += 1;
    guide.updatedAt = stamp(guide.revision);
    await page.click('#messages .rd-cite[data-cite="S1"]');
    await page.waitForFunction(() => {
      const panel = document.querySelector('#messages .rd-cite-panel:not([hidden])');
      return panel && /changed/i.test(panel.textContent);
    });
    citeText = await page.innerText('#messages .rd-cite-panel:not([hidden])');
    assert.match(citeText, /This source changed since this answer/);
    assert.match(citeText, /balanced tree search takes O\(log n\)/);
    assert.doesNotMatch(citeText, /This text changed after the reply/);
    db.sources.cs = db.sources.cs.filter((item) => item.id !== 'p-cs');
    await page.click('#messages .rd-cite[data-cite="S2"]');
    await page.waitForFunction(() => {
      const panel = document.querySelector('#messages .rd-cite-panel:not([hidden])');
      return panel && /removed/i.test(panel.textContent);
    });
    citeText = await page.innerText('#messages .rd-cite-panel:not([hidden])');
    assert.match(citeText, /This source was removed since this answer/);
    assert.doesNotMatch(citeText, /Insert 1, 2 and 3/);

    // Layout, labels and keyboard focus at 390, 800 and 1280 px with review, panel and citation visible.
    await page.fill('#question', 'Why does a balanced tree search take O(log n)?');
    await page.click('#send');
    await page.waitForSelector('#source-review .rd-review');
    await page.focus('#rd-review-toggle');
    await page.keyboard.press('Enter');
    await page.waitForSelector('#rd-review-body:not([hidden])');
    for (const width of [390, 800, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      await page.waitForTimeout(60);
      const layout = await page.evaluate(() => {
        const visible = (el) => {
          const rect = el.getBoundingClientRect();
          const style = getComputedStyle(el);
          return rect.width > 0.5 && rect.height > 0.5 && style.visibility !== 'hidden' && !el.closest('[hidden]');
        };
        const labelled = (button) =>
          Boolean(
            (button.getAttribute('aria-label') || '').trim() ||
              (button.innerText || button.textContent || button.title || '').trim(),
          );
        const boxes = ['#source-strip', '#source-review', '#messages .rd-cite-panel:not([hidden])']
          .map((selector) => [selector, document.querySelector(selector)])
          .filter(([, el]) => el && visible(el))
          .map(([selector, el]) => {
            const rect = el.getBoundingClientRect();
            return { selector, left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
          });
        const unlabeled = [...document.querySelectorAll('#source-strip button, #source-review button, .rd-cite')]
          .filter(visible)
          .filter((button) => !labelled(button))
          .map((button) => button.outerHTML.slice(0, 80));
        return {
          width: innerWidth,
          documentWidth: document.documentElement.scrollWidth,
          bodyWidth: document.body.scrollWidth,
          unlabeled,
          boxes,
        };
      });
      assert.ok(layout.documentWidth <= layout.width, `horizontal overflow at ${width}px: ${JSON.stringify(layout)}`);
      assert.ok(layout.bodyWidth <= layout.width + 1, `body overflow at ${width}px: ${JSON.stringify(layout)}`);
      assert.deepEqual(layout.unlabeled, [], `unlabelled controls at ${width}px`);
      for (const box of layout.boxes) {
        assert.ok(
          box.left >= -1 && box.right <= layout.width + 1 && box.top >= -1 && box.bottom <= 901,
          `off-screen ${box.selector} at ${width}px: ${JSON.stringify(box)}`,
        );
      }
      // Open the sources panel at this width and make sure it stays inside the viewport.
      await page.click('#source-manage');
      await page.waitForSelector('#sources-panel:not([hidden])');
      await page.waitForFunction(() => document.querySelectorAll('#sources-panel .rd-source').length > 0);
      const panelBox = await page.locator('#sources-panel').evaluate((el) => {
        const rect = el.getBoundingClientRect();
        return {
          left: rect.left,
          right: rect.right,
          top: rect.top,
          bottom: rect.bottom,
          width: innerWidth,
          height: innerHeight,
          documentWidth: document.documentElement.scrollWidth,
        };
      });
      assert.ok(
        panelBox.left >= -1 && panelBox.right <= panelBox.width + 1 && panelBox.top >= -1 && panelBox.bottom <= panelBox.height + 1,
        `sources panel outside viewport at ${width}px: ${JSON.stringify(panelBox)}`,
      );
      assert.ok(panelBox.documentWidth <= panelBox.width, `panel overflow at ${width}px: ${JSON.stringify(panelBox)}`);
      if (process.env.REDE_SCREENSHOTS) {
        await page.screenshot({ path: path.join(screenshotDir, `rede-sources-${width}.png`) });
      }
      await page.click('#sources-panel [data-panel-close]');
      await page.waitForSelector('#sources-panel', { state: 'hidden' });
    }
    await page.setViewportSize({ width: 1280, height: 900 });

    // Saving a cited reply as a note expands source labels to plain source names.
    const citedIndex = csThread.messages.findIndex((message) => message.citations?.length);
    assert.ok(citedIndex >= 0);
    await page.click(`#messages [data-note="${citedIndex}"]`);
    await page.click('.rns-dialog [data-action=original]');
    await page.evaluate(() => window.redeStorage.flush());
    const savedCitedNote = db.studies['t-cs'].notes.find((item) => item.body.includes('(Source:'));
    assert.ok(savedCitedNote);
    assert.match(savedCitedNote.body, /\(Source: Data Structures guide, Search cost\)/);
    assert.doesNotMatch(savedCitedNote.body, /\[S\d+\]/);

    // Depth buttons reuse the learner’s last typed question with sources on and in course-only mode.
    await page.selectOption('#chat-role', 'Tutor');
    await page.selectOption('#depth-mode', '3'); // Simplify is only offered above level 1.
    const depthQuestion = 'Explain why balanced tree search is fast';
    await page.fill('#question', depthQuestion);
    await page.keyboard.press('Enter');
    await page.waitForSelector('#rd-review-send');
    await page.click('#rd-review-send');
    await page.waitForSelector('#messages [data-depth="simplify"]');
    db.calls.length = 0;
    await page.click('#messages [data-depth="simplify"]');
    await page.waitForSelector('#rd-review-send');
    assert.equal(db.calls.find((call) => call.name === 'rede_retrieve').args.query, depthQuestion);
    await page.click('#rd-review-send');
    await page.waitForSelector('#source-review .rd-review', { state: 'hidden' });
    root = await rootNow();
    const depthButtonMessage = root.threads.find((thread) => thread.id === 't-cs').messages.findLast((message) => message.role === 'user');
    assert.equal(depthButtonMessage.depthAction, 'simplify');
    await page.check('#source-only-toggle');
    db.calls.length = 0;
    await page.click('#messages [data-depth="simplify"]');
    await page.waitForSelector('#rd-review-send');
    assert.equal(db.calls.find((call) => call.name === 'rede_retrieve').args.query, depthQuestion);
    await page.click('#rd-review-cancel');

    // Late retrievals are discarded after a composer edit, a setting change or a thread switch.
    const lateRetrieval = async (change) => {
      db.calls.length = 0;
      db.holdRetrieve = true;
      await page.fill('#question', 'A question whose retrieval is delayed');
      await page.keyboard.press('Enter');
      while (!db.calls.some((call) => call.name === 'rede_retrieve')) await new Promise((resolve) => setTimeout(resolve, 10));
      await change();
      await page.evaluate(() => window.releaseRetrieve());
      await page.waitForTimeout(30);
      assert.equal(await page.locator('#source-review .rd-review').count(), 0);
      assert.equal(db.calls.some((call) => call.name === 'rede_cited_chat' || call.name === 'rede_chat'), false);
    };
    await lateRetrieval(async () => page.fill('#question', 'Edited while retrieval was running'));
    await lateRetrieval(async () => page.click('#source-only-toggle'));
    await lateRetrieval(async () => page.click('[data-thread=t-ma]'));
    await page.click('[data-thread=t-cs]');

    // Moving the current thread to standalone removes course source controls immediately.
    await waitControl('true');
    await page.check('#source-only-toggle');
    await page.click('#crumb');
    await page.selectOption('dialog[open] form select', '');
    await page.click('dialog[open] form button');
    await page.waitForSelector('#source-strip', { state: 'hidden' });
    assert.equal(await page.isVisible('#source-only'), false);

    // A response keeps the course used for retrieval when its thread moves during the request.
    await page.click('#crumb');
    await page.selectOption('dialog[open] form select', 'cs');
    await page.click('dialog[open] form button');
    await page.waitForSelector('#source-strip:not([hidden])');
    await waitControl('true');
    db.holdCited = true;
    await page.fill('#question', 'Why is balanced tree search fast?');
    await page.click('#send');
    await page.waitForSelector('#rd-review-send');
    await page.click('#rd-review-send');
    await page.exposeFunction('hasPendingRequest', () => db.pending.size > 0);
    await page.waitForFunction(() => window.hasPendingRequest());
    await page.click('#crumb');
    await page.selectOption('dialog[open] form select', 'ma');
    await page.click('dialog[open] form button');
    const citationCount = await page.locator('#messages .rd-cite[data-cite="S1"]').count();
    await page.evaluate(() => window.releaseCited());
    await page.waitForFunction((count) => document.querySelectorAll('#messages .rd-cite[data-cite="S1"]').length > count, citationCount);
    db.calls.length = 0;
    await page.locator('#messages .rd-cite[data-cite="S1"]').last().click();
    await page.waitForSelector('#messages .rd-cite-panel:not([hidden]) .rd-cite-text:has-text("This text changed after the reply")');
    const movedCitation = db.calls.find((call) => call.name === 'rede_citation_open');
    assert.equal(movedCitation.args.courseId, 'cs');
    assert.equal(movedCitation.args.sourceId, 'g-cs');
    assert.equal(movedCitation.args.revision, guide.revision);

    assert.deepEqual(errors, []);
    console.log('rede sources, review, citations, missing states, mock lock and layout passed.');
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

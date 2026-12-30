// Notes, generated changes and practice, with sample content and a simulated desktop bridge.
// Data lives outside the page, so a reload behaves like restarting the app.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const path = require('node:path');

const body =
  'Intro text.\n\n## Same\n\nFirst passage.\n\n## Other\n\nOther passage.\n\n## Same\n\nSecond passage.';
const reference = { role: 'Tutor', agent: 'Codex', threadId: 'notes', date: 1766800000000 };
const thread = (id, title, messages = []) => ({
  id, title, course: '', messages, draft: '', mode: 'Chat', depthMode: 'auto', agent: 'Codex', model: 'Auto', effort: 'Auto',
});
const note = (title, text) => ({ title, body: text, authored: true, versions: [] });
const db = {
  revision: 1,
  imported: true,
  root: {
    current: 'notes',
    threads: [
      thread('notes', 'Notes test', [
        { role: 'user', text: 'Explain this.' },
        { role: 'assistant', agent: 'Codex', mode: 'Tutor', text: 'A reply from the conversation.' },
      ]),
      thread('blank', 'Blank note', [{ role: 'assistant', agent: 'Codex', mode: 'Tutor', text: 'A reply to reuse.' }]),
    ],
    timings: {},
  },
  studies: {
    notes: {
      notes: [note('Notebook', body), note('Second', 'Second note.')],
      active: 0, pos: 0, learned: [],
      cards: [['First question?', 'First answer'], ['Second question?', 'Second answer']],
      chats: { note0: [{ role: 'You', text: 'What is this?' }, { role: 'Tutor', text: 'A generated passage.', reference }] },
    },
  },
};
// Mirrors the required fields in src-tauri/src/rede_materials.rs, which rejects the whole save if one is missing.
function validate(study) {
  const text = (value, keys) => keys.forEach((key) => assert.equal(typeof value[key], 'string', `missing ${key}`));
  for (const n of study.notes || []) {
    text(n, ['title', 'body']);
    n.versions.forEach((v) => (text(v, ['title', 'body']), assert(Number.isInteger(v.date))));
  }
  if (study.draft) text(study.draft, ['title', 'body']);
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
    await page.exposeFunction('bridge', (name, args = {}) => {
      if (name === 'rede_workspace_open') return db;
      if (name === 'rede_workspace_save') {
        assert.equal(args.revision, db.revision);
        Object.values(args.studies).forEach(validate);
        if (args.root) db.root = args.root;
        Object.assign(db.studies, args.studies);
        for (const [id, text] of Object.entries(args.drafts || {})) {
          const thread = db.root.threads.find((item) => item.id === id);
          if (thread) thread.draft = text;
        }
        return { revision: ++db.revision };
      }
      if (name === 'council_view') return { lead: 'codex', checker: 'codex', agents: [{ id: 'codex', mode: 'automatic' }] };
      if (['list_courses', 'rede_codex_models', 'rede_recent_runs', 'rede_depth_evidence'].includes(name)) return [];
      return null;
    });
    await page.addInitScript(() => {
      window.__TAURI__ = { core: { invoke: (name, args) => window.bridge(name, args) } };
    });

    const tab = (name) => page.click(`#tabs [data-tool=${name}]`);
    const act = (name) => page.click(`#study [data-study="${name}"]`);
    const shown = () => page.innerText('#document');
    const saved = async (id = 'notes') => {
      await page.evaluate(() => window.redeStorage.flush());
      assert.equal(await page.isVisible('#storage-status'), false, 'the desktop refused a save');
      return structuredClone(db.studies[id]);
    };
    const start = async (id = 'notes', tool = 'Notes') => {
      await page.goto('https://rede.test/rede.html');
      await page.waitForSelector('#shell:not([inert])');
      await page.click(`[data-thread=${id}]`);
      if (!(await page.isVisible('#tabs'))) await page.click('#tools');
      await tab(tool);
    };
    const restart = async (...where) => {
      await saved();
      await start(...where);
    };
    await start();

    // 1. A tutor reply is reviewed first. It survives a tool switch and a restart. Discard changes nothing.
    await act('append');
    assert.match(await shown(), /Text to add[\s\S]*A generated passage\./);
    assert.equal((await saved()).notes[0].body, body);
    await tab('Cards');
    await tab('Notes');
    assert.match(await shown(), /A generated passage\./);
    await restart();
    assert.match(await shown(), /Review note change[\s\S]*A generated passage\./);
    if (process.env.REDE_SCREENSHOTS)
      await page.screenshot({ path: path.join(__dirname, '../../../docs/rede/rede-review-change.png') });
    await act('discard');
    let study = await saved();
    assert.equal(study.draft, undefined);
    assert.equal(study.notes[0].body, body);
    assert.equal(study.notes[0].versions.length, 0);

    // Save makes one version and records who wrote the text. The older version keeps its own record.
    await act('append');
    await act('accept');
    study = await saved();
    assert.equal(study.notes[0].body, body + '\n\nA generated passage.');
    assert.equal(study.notes[0].versions.length, 1);
    assert.deepEqual(study.notes[0].references, [reference]);
    assert.deepEqual(study.notes[0].versions[0].references, []);
    assert.match(await shown(), /Includes text from Tutor, Codex/);
    // Edit before saving is still one version, and the same source is listed once.
    await act('append');
    await act('revise');
    await page.fill('[aria-label="Note body"]', 'Changed my mind.');
    await restart();
    await act('back');
    assert.match(await shown(), /Review note change[\s\S]*A generated passage\./);
    await act('revise');
    await page.fill('[aria-label="Note body"]', body + '\n\nMy wording.');
    await page.click('[data-form=edit] .fs-primary');
    study = await saved();
    assert.equal(study.notes[0].versions.length, 2);
    assert.deepEqual(study.notes[0].references, [reference]);
    // Restoring brings back that version's text and sources, and keeps the replaced text.
    await act('versions');
    await page.locator('#study details').nth(1).locator('summary').click();
    await act('restore-1');
    study = await saved();
    assert.equal(study.notes[0].body, body);
    assert.deepEqual(study.notes[0].references, []);
    assert.equal(study.notes[0].versions[0].body, body + '\n\nMy wording.');
    assert.deepEqual(study.notes[0].versions[0].references, [reference]);

    // 2. An open draft blocks anything that would replace it, but not new cards or a separate new note.
    await act('topic-0');
    await page.fill('[aria-label="Subtopic body"]', 'Unfinished thought.');
    await page.evaluate(() => window.redeAddMaterial({ id: 'notes', title: 'Reply' }, 'Notes', 'Saved reply'));
    study = await saved();
    assert.equal(study.draft.body, 'Unfinished thought.');
    assert.equal(study.active, 0);
    assert.equal(study.notes.at(-1).body, 'Saved reply');
    assert.equal(await page.evaluate(() => window.redeSelectNote({ id: 'notes' }, 1)), false);
    await tab('Cards');
    await act('add');
    await page.fill('[aria-label="Question"]', 'Drafting card?');
    await page.fill('[aria-label="Answer"]', 'Yes');
    await page.click('[data-form=card] .fs-primary');
    assert.deepEqual((await saved()).cards.at(-1), ['Drafting card?', 'Yes']);
    await tab('Notes');
    assert.equal(await page.inputValue('[aria-label="Subtopic body"]'), 'Unfinished thought.');
    await act('back');

    // 3. Edits reach the passage the student opened, even with repeated headings.
    await act('ask-2');
    assert.match(await page.getAttribute('.fs-chat input', 'placeholder'), /Same.*2 of 2/);
    await act('topic-0');
    await page.fill('[aria-label="Subtopic title"]', 'Renamed');
    await page.fill('[aria-label="Subtopic body"]', 'Updated first passage.');
    await saved();
    db.studies.notes.notes[0].body =
      '## Same\n\nSecond passage.\n\n## Moved\n\nOther passage.\n\n## Same\n\nFirst passage.';
    await start();
    await page.click('[data-form=topic] .fs-primary');
    assert.equal(
      (await saved()).notes[0].body,
      '## Same\n\nSecond passage.\n\n## Moved\n\nOther passage.\n\n## Renamed\n\nUpdated first passage.',
    );
    // If the passage is gone, keep the draft and say so.
    await act('topic-0');
    await page.fill('[aria-label="Subtopic body"]', 'Do not guess.');
    await saved();
    db.studies.notes.notes[0].body = '## Moved\n\nOther passage.';
    await start();
    await page.click('[data-form=topic] .fs-primary');
    assert.match(await page.innerText('.fs-draft-error'), /changed or removed/);
    study = await saved();
    assert.equal(study.notes[0].body, '## Moved\n\nOther passage.');
    assert.equal(study.draft.body, 'Do not guess.');
    await act('back');
    // Identical sections stay editable, and only the chosen one changes.
    await saved();
    db.studies.notes.notes[0].body = '## Twin\n\nText.\n\n## Twin\n\nText.';
    await start();
    await act('topic-1');
    await page.fill('[aria-label="Subtopic body"]', 'Second twin.');
    await page.click('[data-form=topic] .fs-primary');
    assert.equal((await saved()).notes[0].body, '## Twin\n\nText.\n\n## Twin\n\nSecond twin.');

    // 4. A copy starts its own history. Restoring at the 20 version limit keeps the replaced text.
    await act('duplicate');
    study = await saved();
    assert.equal(study.notes.at(-1).title, study.notes[0].title + ' (copy)');
    assert.equal(study.notes.at(-1).body, study.notes[0].body);
    assert.equal(study.active, study.notes.length - 1);
    assert.deepEqual(study.notes.at(-1).versions, []);
    assert(study.notes[0].versions.length > 0);
    db.studies.notes.active = 0;
    db.studies.notes.notes[0].versions = Array.from({ length: 20 }, (_, i) => ({ title: 'v' + i, body: 'old ' + i, date: i }));
    await start();
    await act('versions');
    await page.locator('#study details').nth(19).locator('summary').click();
    await act('restore-19');
    study = await saved();
    assert.equal(study.notes[0].body, 'old 19');
    assert.equal(study.notes[0].versions.length, 20);
    assert.match(study.notes[0].versions[0].body, /Second twin/);

    // 5. "Use last reply" asks how the note should read first.
    await start('blank');
    await act('copy');
    assert.match(await page.innerText('.rns-dialog'), /How do you like your notes\?/);
    await page.click('.rns-dialog [data-action=original]');
    study = await saved('blank');
    assert.equal(study.notes[0].body, 'A reply to reuse.');
    // The sample reply has no date, so none is invented.
    assert.deepEqual(study.notes[0].references, [{ role: 'Tutor', agent: 'Codex', threadId: 'blank' }]);
    assert.match(await shown(), /Includes text from Tutor, Codex/);
    assert.doesNotMatch(await shown(), /Invalid Date/);

    // 6. Passage to card, quiz, then a timed exam that resumes after a restart.
    await saved('blank');
    db.studies.notes.notes[0].body = '## Trees\n\nA passage to remember.';
    await start();
    await page.locator('.fs-topic p', { hasText: 'A passage to remember.' }).selectText();
    await page.locator('.fs-topic p', { hasText: 'A passage to remember.' }).dispatchEvent('mouseup');
    await page.click('.fs-selection [data-study=add]');
    assert.equal(await page.inputValue('[aria-label="Answer"]'), 'A passage to remember.');
    await page.fill('[aria-label="Question"]', 'What should you remember?');
    await page.click('[data-form=card] .fs-primary');
    study = await saved();
    assert.deepEqual(study.cards.at(-1), ['What should you remember?', 'A passage to remember.']);
    await tab('Quiz');
    await act('start');
    await act('option-0');
    study = await saved();
    assert.equal(study.Quiz.responses[0], study.Quiz.questions[0].options[0]);
    await tab('Exam');
    await act('start');
    await act('option-0');
    const exam = (await saved()).Exam;
    await restart('notes', 'Exam');
    await page.waitForSelector('#study [data-study="option-0"][aria-pressed=true]');
    assert.deepEqual((await saved()).Exam, exam);

    assert.deepEqual(errors, []);
    console.log('rede notes, reviewed changes, sources, versions, cards and exam resume passed.');
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

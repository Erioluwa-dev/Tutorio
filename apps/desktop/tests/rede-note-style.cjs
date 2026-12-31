// Desktop bridge tests for note style and reviewed rewrites.
const {chromium} = require('playwright');
const assert = require('node:assert/strict');
const path = require('node:path');
const sample = 'PRIVATE SAMPLE: concise notes in my own words';
const thread = (id, course = '') => ({id, title:'Calculus II', course, messages:[{role:'assistant', text:'An explanation of integration with an example.', mode:'Tutor'}], draft:'', mode:'Chat', agent:'Codex', model:'Auto', effort:'Auto'});
const db = {revision:1, imported:true, root:{current:'one', threads:[thread('one', 'math'), thread('two', 'math'), thread('standalone')], courses:[{id:'math', title:'Mathematics'}], timings:{}}, studies:{}};
let response = '## Introduction\n\nLearn integration.\n\n## Worked examples\n\nIntegrate x.\n\n## Why this approach\n\nIt reverses differentiation.';
let pending, saves = [];
(async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({viewport:{width:1280, height:900}});
    page.setDefaultTimeout(5000);
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      return url.origin === 'https://rede.test' ? route.fulfill({path:path.join(__dirname, '../ui', url.pathname)}) : route.abort();
    });
    await page.exposeFunction('bridge', async (name, args = {}) => {
      if (name === 'rede_workspace_open') return db;
      if (name === 'rede_workspace_save') {
        saves.push(JSON.stringify(args));
        assert(!saves.at(-1).includes(sample));
        if (args.root) db.root = structuredClone(args.root);
        Object.assign(db.studies, structuredClone(args.studies));
        return {revision:++db.revision};
      }
      if (name === 'council_view') return {lead:'codex', checker:'codex', agents:[{id:'codex', mode:'automatic'}]};
      if (['list_courses','rede_agent_models','rede_recent_runs','rede_depth_evidence'].includes(name)) return [];
      if (name === 'rede_cancel') { pending?.(); return true; }
      if (name === 'rede_chat') {
        assert.deepEqual(args.history, []);
        if (args.prompt.includes('Describe how this sample')) return JSON.stringify({layout:'bullets', detail:'short', examples:'numbered', emphasis:'terms', sections:null});
        if (response === 'WAIT') return new Promise(resolve => { pending = () => resolve('cancelled'); });
        if (response === 'FAIL') throw Error('agent failed');
        return response;
      }
      return null;
    });
    await page.addInitScript(() => { window.__TAURI__ = {core:{invoke:(name, args) => window.bridge(name, args)}}; });
    await page.goto('https://rede.test/rede.html');
    await page.waitForSelector('#shell:not([inert])');
    const act = name => page.locator(`.rns-dialog [data-action="${name}"]`).click();
    const reply = () => page.locator('#messages [data-note]').last().click();
    const notes = async () => { if (!await page.isVisible('#tabs')) await page.click('#tools'); await page.click('#tabs [data-tool=Notes]'); };
    const flush = () => page.evaluate(() => window.redeStorage.flush());
    await reply();
    assert(await page.locator('.rns-dialog').getByText('How do you like your notes?').isVisible());
    assert(await page.locator('[name=level][value=simple]').isChecked());
    assert.equal(await page.locator('[name=kind]').inputValue(), 'calculation');
    await act('generate'); await page.locator('.rns-dialog').getByText('Your draft').first().waitFor(); await act('save'); await flush();
    assert.match(db.studies.one.notes[0].body, /Learn integration/);
    await page.click('#tabs [data-tool=Chat]').catch(() => {});
    await reply(); await page.locator('[name=level][value=technical]').check();
    await page.locator('.rns-dialog summary').click(); await page.locator('[name=sample]').fill(sample);
    await act('generate'); await page.locator('[name=scope][value=default]').waitFor(); assert(await page.locator('[name=scope][value=default]').isChecked());
    await act('save'); await flush(); assert.equal(db.root.preferences.noteStyles.default.level, 'technical');
    await reply(); await page.locator('.rns-dialog').getByText('Using your saved style').first().waitFor(); await act('discard');
    await reply(); await act('change'); await page.locator('[name=level][value=simple]').check(); await act('generate'); await page.locator('[name=scope][value=course]').check(); await act('save'); await flush();
    assert.equal(db.root.preferences.noteStyles.courses.math.level, 'simple');
    await reply(); await act('change'); await act('original'); await flush(); assert.match(db.studies.one.notes.at(-1).body, /An explanation/);
    response = 'WAIT'; await reply(); await page.locator('.rns-dialog').getByText('Writing your note...').first().waitFor(); await act('close');
    response = 'FAIL'; await reply(); await page.locator('.rns-dialog').getByText("I couldn't finish your draft. Your note is unchanged.").waitFor();
    response = 'INSUFFICIENT_SOURCE'; await act('retry'); await page.locator('.rns-dialog').getByText('I need more information. Choose a longer reply.').waitFor(); await act('close');
    response = '## Introduction\n\nNew note.\n\n## Examples\n\nExample.\n\n## Key points\n\nFacts.';
    await notes(); await page.click('[data-study=rewrite]'); await page.locator('[data-action=replace]').waitFor();
    await act('change'); assert.equal(await page.locator('[data-action=original]').count(), 0);
    await act('generate'); await page.locator('[data-action=replace]').waitFor(); await act('replace'); await flush();
    assert(db.studies.one.notes[db.studies.one.active].versions.length);
    await page.click('[data-study=versions]'); await page.locator('#study details summary').first().click(); await page.click('[data-study=restore-0]');
    await page.click('[data-study=rewrite]'); await page.locator('[data-action=replace]').waitFor();
    await page.evaluate(() => { const t = {id:'one'}; const d = window.redeStudyRead(t); d.notes[d.active].body = 'Changed meanwhile'; window.redeStudyWrite(t, d); });
    await act('replace'); await page.locator('.rns-dialog').getByText('This note changed while you were working.').waitFor(); await act('save-new');
    await page.click('[data-study=edit]'); await page.fill('[aria-label="Note body"]', 'Half typed'); await reply(); await page.getByText('Save or cancel your open draft first.').waitFor();
    await page.locator('#modal button').first().click(); await page.click('[data-study=back]');
    // A template saved from the toolbar can cover every note, and closing a finished draft keeps it within reach.
    await notes(); await page.click('[data-study=style]'); assert(await page.locator('[name=scope][value=default]').isChecked());
    await page.locator('[name=level][value=technical]').check(); await act('save-template'); await flush();
    assert.equal(db.root.preferences.noteStyles.default.level, 'technical');
    await reply(); await page.locator('.rns-dialog [data-action=save]').waitFor();
    const drafted = await page.evaluate(() => window.redeStudyRead({id:'one'}).draft.body);
    await act('edit'); await page.fill('.rns-dialog [name=body]', ''); await act('cancel-edit');
    assert.equal(await page.evaluate(() => window.redeStudyRead({id:'one'}).draft.body), drafted);
    await act('edit'); await page.fill('.rns-dialog [name=body]', 'Typing survives close');
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(() => window.redeStudyRead({id:'one'}).draft.body), 'Typing survives close');
    assert(await page.locator('[data-study=openDraft]').isVisible());
    await notes(); await page.locator('.rns-dialog [data-action=save]').waitFor(); await page.keyboard.press('Escape');
    await page.click('[data-study=openDraft]'); await act('change'); await act('generate'); await act('discard');
    await page.evaluate(() => window.redeAddMaterial({id:'one', title:'Suggested note'}, 'Notes', 'Suggested content'));
    assert.match(await page.locator('#study article').innerText(), /Suggested content/);
    await page.click('[data-study=edit]');
    await page.evaluate(() => window.redeAddMaterial({id:'one', title:'Added before typing'}, 'Notes', 'Early content'));
    await page.fill('[aria-label="Note body"]', 'Unfinished edit');
    await page.evaluate(() => window.redeAddMaterial({id:'one', title:'Another suggestion'}, 'Notes', 'Other content'));
    assert.equal(await page.locator('[aria-label="Note body"]').inputValue(), 'Unfinished edit');
    assert.equal(await page.evaluate(() => window.redeStudyRead({id:'one'}).notes[window.redeStudyRead({id:'one'}).active].title), 'Suggested note');
    await page.click('[data-study=back]');
    if (process.env.REDE_SHOTS) {
      const shot = name => page.screenshot({path:path.join(process.env.REDE_SHOTS, name + '.png')});
      await notes(); await shot('toolbar-1280');
      const styles = await page.evaluate(() => { const p = window.redeNoteContext().preferences, old = p.noteStyles; delete p.noteStyles; return old; });
      for (const width of [1280, 390]) {
        await page.setViewportSize({width, height:844});
        await page.evaluate(() => window.redeNoteStyle.draft({id:'two', title:'Calculus II', course:'math', agent:'Codex', model:'Auto', effort:'Auto'}, {source:'Integration reverses differentiation.', title:'Calculus II'}));
        await page.locator('.rns-dialog summary').click(); await page.locator('[name=sample]').fill('Topic: Derivatives\n1. What it is\n2. Two solved examples\n3. Why it works');
        await shot('style-' + width); await act('generate'); await page.locator('[name=scope][value=default]').waitFor(); await shot('draft-' + width); await act('discard');
      }
      await page.evaluate(value => { window.redeNoteContext().preferences.noteStyles = value; }, styles);
    }
    await page.setViewportSize({width:390,height:844});
    await page.evaluate(() => window.redeNoteStyle.draft({id:'standalone', title:'Calculus II', course:'', agent:'Codex', model:'Auto', effort:'Auto'}, {source:'A useful explanation.',title:'Calculus II'}));
    await page.locator('[data-action=discard]').waitFor();
    assert.equal(await page.locator('[name=scope][value=course]').count(), 0);
    await act('edit'); await page.fill('.rns-dialog [name=body]', 'Shortcut keeps typing');
    await page.keyboard.press('Control+k');
    assert.equal(await page.evaluate(() => window.redeStudyRead({id:'standalone'}).draft.body), 'Shortcut keeps typing');
    await page.keyboard.press('Escape');
    await page.evaluate(() => window.redeNoteStyle.resume({id:'standalone', title:'Calculus II', course:'', agent:'Codex', model:'Auto', effort:'Auto'}));
    await page.locator('[data-action=discard]').focus(); await page.keyboard.press('Enter');
    await page.evaluate(() => window.redeNoteStyle.draft({id:'standalone', title:'Calculus II', course:'', agent:'Codex', model:'Auto', effort:'Auto'}, {source:'A useful explanation.',title:'Calculus II'}));
    await page.locator('[data-action=discard]').waitFor(); await act('edit');
    await page.fill('.rns-dialog [name=body]', 'New chat shortcut keeps typing');
    await page.keyboard.press('Control+j');
    assert.equal(await page.evaluate(() => window.redeStudyRead({id:'standalone'}).draft.body), 'New chat shortcut keeps typing');
    await flush(); assert(saves.length);
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });

// Practice storage uses the same helpers as the desktop page.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const studies = { t: { notes: [{title:'Note', body:'## Rule\n\nExplanation', versions:[]}], active:0, cards:[['Old?', 'Old answer']], learned:[0], pos:0, chats:{} } };
const calls = [];
const window = { addEventListener() {}, redeStorage: { getStudy: id => studies[id], setStudy: (id, value) => { calls.push('rede_workspace_save'); studies[id] = value; } } };
const context = vm.createContext({window, TextEncoder, console, clearInterval: () => {}, setInterval: () => 1});
for (const file of ['rede-markdown.js', 'rede-notes.js', 'rede-study.js']) vm.runInContext(fs.readFileSync(path.join(__dirname, '../ui', file), 'utf8'), context);
const result = window.redeAddMaterial({id:'t'}, 'Cards', JSON.stringify([
  {q:'Old', a:'different', why:'duplicate', hint:'hint', section:'Rule'},
  {q:'New?', a:'answer', why:'Because', hint:'Think', section:'Rule'}
]));
assert.equal(result.added, 1);
assert.equal(result.skipped, 1);
assert.deepEqual(JSON.parse(JSON.stringify(studies.t.cards)), [['Old?', 'Old answer'], ['New?', 'answer']]);
assert.equal(studies.t.cardDetails[1].why, 'Because');
assert.equal(studies.t.cardDetails[1].hint, 'Think');
assert.deepEqual(studies.t.learned, [0]);
assert.equal(studies.t.pos, 0);
assert.deepEqual(calls, ['rede_workspace_save']);
console.log('Practice card storage passed.');

// Exercise the actual drawing and answer actions without a browser.
function mount(kind) {
  const scroll = {innerHTML:'', scrollTop:0};
  const input = {value:'', oninput:null};
  const chat = {hidden:false, innerHTML:'', querySelector: selector => selector === 'input' ? input : {scrollTop:0, scrollHeight:0, disabled:false}};
  const root = {isConnected:true, querySelector: selector => selector === '.fs-scroll' ? scroll : selector === '.fs-chat' ? chat : selector === '.fs-clock' ? {} : null};
  const el = {firstElementChild:root, set innerHTML(value) {}};
  window.renderStudy(el, kind, {id:'t', title:'Practice', messages:[]});
  return {scroll, root, click(action) { root.onclick({target:{closest: () => ({dataset:{study:action}})}}); }};
}
studies.t.learned = [];
studies.t.cards = [['Old?', 'Old answer'], ['New?', 'answer']];
studies.t.cardDetails = [{}, {why:'Because', hint:'Think', section:'Rule', noteId:'n1'}];
let panel = mount('Cards');
assert.match(panel.scroll.innerHTML, /Old\?/);
panel.click('flip');
assert.match(panel.scroll.innerHTML, /Old answer/);
panel.click('next');
assert.match(panel.scroll.innerHTML, /Show hint/);
panel.click('hint');
assert.match(panel.scroll.innerHTML, /Think/);
panel.click('flip');
assert.match(panel.scroll.innerHTML, /Because/);
panel = mount('Quiz');
panel.click('start');
let active = studies.t.Quiz;
assert.equal(active.questions.find(q => q.q === 'New?').why, 'Because');
const first = active.questions[0];
panel.click('option-' + first.options.findIndex(value => value !== first.a));
assert.match(panel.scroll.innerHTML, /The correct answer is/);
if (first.why) assert.match(panel.scroll.innerHTML, /Because/);
panel = mount('Exam');
panel.click('start');
active = studies.t.Exam;
for (let i = 0; i < active.questions.length; i++) {
  const item = active.questions[i];
  panel.click('option-' + item.options.findIndex(value => value !== item.a));
  assert.doesNotMatch(panel.scroll.innerHTML, /Because/);
  panel.click(i === active.questions.length - 1 ? 'submit' : 'advance');
}
assert.match(panel.scroll.innerHTML, /The correct answer is/);
assert.match(panel.scroll.innerHTML, /Because/);
const quizText = '[{"q":"Which?","options":["a","b","c"],"a":"b","why":"The rule.","section":"Rule"}]';
studies.t.notes[0].body = '## Rule\n\nText.\n\n## Quiz\n\n```quiz\n' + quizText + '\n```\n\n```quiz\nbroken\n```';
panel = mount('Notes');
assert.match(panel.scroll.innerHTML, /type="radio"/);
assert.match(panel.scroll.innerHTML, /I couldn't load these questions/);
assert.match(panel.scroll.innerHTML, /data-part="1"/);
assert.equal((panel.scroll.innerHTML.match(/class="fs-topic"/g) || []).length, 2);

// The lead's browser runner supplies Playwright. Keep the storage checks usable without it.
let chromium;
try { ({ chromium } = require('playwright')); } catch {
  console.log('Browser practice checks need Playwright and were not run.');
}
if (chromium) (async () => {
  const quiz = '[{"q":"Which word?","options":["run","runs","running"],"a":"runs","why":"She takes runs.","section":"Rule"}]';
  const markdown = '## Rule\n\nUse the singular verb.\n\n## Quiz\n\n```quiz\n' + quiz + '\n```\n\n```quiz\ninvalid\n```';
  const thread = {id:'practice', title:'Practice', course:'', messages:[], draft:'', mode:'Chat', depthMode:'auto', agent:'Codex', model:'Auto', effort:'Auto'};
  const db = {revision:1, imported:true, root:{current:'practice', threads:[thread], timings:{}}, studies:{practice:{notes:[{title:'Grammar', body:markdown, noteId:'note-1', authored:true, versions:[]}], active:0, cards:[['Old?', 'First'], ['New?', 'Second']], cardDetails:[{}, {why:'Because it is second.', hint:'Think second.', section:'Rule', noteId:'note-1'}], pos:0, learned:[], chats:{}}}};
  const invoked = [];
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({viewport:{width:390,height:844}});
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.setDefaultTimeout(5000);
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin !== 'https://rede.test') return route.abort();
      return route.fulfill({path:path.join(__dirname, '../ui', url.pathname)});
    });
    await page.exposeFunction('bridge', (name, args = {}) => {
      invoked.push(name);
      if (name === 'rede_workspace_open') return db;
      if (name === 'rede_workspace_save') {
        assert.equal(args.revision, db.revision);
        if (args.root) db.root = args.root;
        Object.assign(db.studies, args.studies);
        return {revision:++db.revision};
      }
      if (name === 'council_view') return {lead:'codex', checker:'codex', agents:[{id:'codex', mode:'automatic'}]};
      if (['list_courses','rede_agent_models','rede_recent_runs','rede_depth_evidence'].includes(name)) return [];
      return null;
    });
    await page.addInitScript(() => { window.__TAURI__ = {core:{invoke:(name, args) => window.bridge(name, args)}}; });
    const tab = name => page.click(`#tabs [data-tool="${name}"]`);
    const act = name => page.click(`#study [data-study="${name}"]`);
    const text = () => page.innerText('#document');
    const save = () => page.evaluate(() => window.redeStorage.flush());
    await page.goto('https://rede.test/rede.html');
    await page.waitForSelector('#shell:not([inert])');
    // At phone width the chat list is hidden and this chat is already open.
    if (!(await page.isVisible('#tabs'))) await page.click('#tools');
    await tab('Notes');
    assert.match(await text(), /I couldn't load these questions/);
    await page.locator('[data-quiz="0"] input').nth(0).check();
    await act('inlineCheck-0');
    assert.match(await text(), /The correct answer is runs\.[\s\S]*She takes runs/);
    await act('inlineRead-0');
    assert.equal(await page.evaluate(() => document.activeElement.dataset.part), '0');
    await act('returnQuestion');
    await act('inlineRetry-0');
    await page.locator('[data-quiz="0"] input').nth(1).check();
    await act('inlineCheck-0');
    assert.match(await text(), /Correct\./);
    await tab('Cards');
    assert.match(await text(), /Old\?/);
    await act('flip');
    assert.match(await text(), /First/);
    await act('next');
    await act('hint');
    assert.match(await text(), /Think second/);
    await act('flip');
    assert.match(await text(), /Because it is second/);
    await act('cardRead');
    assert.equal(await page.evaluate(() => document.activeElement.dataset.part), '0');
    await act('returnQuestion');
    await tab('Quiz');
    await act('start');
    await save();
    let test = db.studies.practice.Quiz;
    const questionIndex = test.questions.findIndex(q => q.q === 'New?');
    if (questionIndex) { await act('option-0'); await act('advance'); }
    await save(); test = db.studies.practice.Quiz;
    const item = test.questions[test.index];
    await act('option-' + item.options.findIndex(o => o !== item.a));
    assert.match(await text(), /The correct answer is[\s\S]*Because it is second/);
    await act('testRead-' + test.index);
    await act('returnQuestion');
    await tab('Exam');
    await act('start');
    await save(); test = db.studies.practice.Exam;
    for (let i = 0; i < test.questions.length; i++) {
      const q = test.questions[i];
      await act('option-' + q.options.findIndex(o => o !== q.a));
      assert.doesNotMatch(await text(), /Because it is second/);
      await act(i === test.questions.length - 1 ? 'submit' : 'advance');
    }
    assert.match(await text(), /Because it is second/);
    await save();
    assert.equal(db.studies.practice.notes[0].body, markdown);
    assert.equal(db.studies.practice.cardDetails[1].hint, 'Think second.');
    db.studies.practice.notes[0].body = markdown.replace('## Rule', '## Renamed');
    await page.goto('https://rede.test/rede.html');
    await page.waitForSelector('#shell:not([inert])');
    // At phone width the chat list is hidden and this chat is already open.
    if (!(await page.isVisible('#tabs'))) await page.click('#tools');
    await tab('Notes');
    await page.locator('[data-quiz="0"] input').nth(0).check();
    await act('inlineCheck-0');
    await act('inlineRead-0');
    assert.match(await text(), /This section has changed or moved/);
    await tab('Cards');
    await act('hint');
    assert.match(await text(), /Think second/);
    assert(invoked.every(name => ['rede_set_theme','rede_workspace_open','rede_workspace_save','council_view','list_courses','rede_agent_models','rede_recent_runs','rede_depth_evidence'].includes(name)), invoked.join(', '));
    assert.deepEqual(errors, []);
    console.log('Practice browser checks passed.');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });

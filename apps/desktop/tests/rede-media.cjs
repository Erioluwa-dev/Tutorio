const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const path = require('node:path');
const pixel = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aZkAAAAASUVORK5CYII=';
const picture = {title:'A tree', page:'https://example.org/tree', data:pixel, credit:'Artist', license:'CC BY'};
const video = {id:'abcdefghijk', url:'https://www.youtube.com/watch?v=abcdefghijk', title:'Tree lesson', channel:'Teacher', thumb:pixel};
const db = {revision:1, imported:true, root:{current:'media', threads:[{id:'media', title:'Media', course:'', messages:[{role:'assistant', agent:'Codex', mode:'Tutor', text:'Math $x^2$ and [source](https://example.org).'}], draft:'', mode:'Chat', depthMode:'auto', agent:'Codex', model:'Auto', effort:'Auto'}], timings:{}}, studies:{media:{notes:[{title:'Media', body:'A formula $x^2$.\n\n[[picture: tree]]\n\n[[video: tree]]' + '\n\nA line to scroll past.'.repeat(40), versions:[]}], active:0, cards:[], pos:0, learned:[], chats:{}}}};
(async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({viewport:{width:390,height:844}}), calls = [], errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.route('**/*', route => { const url = new URL(route.request().url()); return url.origin === 'https://rede.test' ? route.fulfill({path:path.join(__dirname, '../ui', url.pathname)}) : route.abort(); });
    await page.exposeFunction('bridge', (name, args = {}) => {
      calls.push({name,args});
      if (name === 'rede_workspace_open') return db;
      if (name === 'rede_workspace_save') { if (args.root) db.root = args.root; Object.assign(db.studies,args.studies); return {revision:++db.revision}; }
      if (name === 'council_view') return {lead:'codex',checker:'codex',agents:[{id:'codex',mode:'automatic'}]};
      if (name === 'rede_find_pictures') return [picture];
      if (name === 'rede_video_check') return args.urls[0].includes('abcdefghijk') ? [video] : [{url:args.urls[0],error:'bad'}];
      if (name === 'rede_math') return args.items.map(() => '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><text y="15">x</text></svg>');
      if (['list_courses','rede_codex_models','rede_recent_runs','rede_depth_evidence'].includes(name)) return [];
      return null;
    });
    await page.addInitScript(() => {window.__TAURI__ = {core:{invoke:(name,args) => window.bridge(name,args)}};});
    await page.goto('https://rede.test/rede.html'); await page.waitForSelector('#shell:not([inert])');
    await page.click('#tools'); await page.click('#tabs [data-tool=Notes]');
    await page.waitForSelector('.rede-math-image');
    await page.fill('[data-media-input=video]', 'half typed');
    await page.click('[data-media=find]');
    await page.evaluate(() => { document.querySelector('.fs-scroll').scrollTop = 100; window.mediaTop = document.querySelector('.fs-scroll').scrollTop; });
    await page.locator('.rede-media-choices button').evaluate(button => button.click());
    assert.equal(await page.locator('[data-media-input=video]').inputValue(), 'half typed');
    assert.equal(await page.evaluate(() => document.querySelector('.fs-scroll').scrollTop), await page.evaluate(() => window.mediaTop));
    assert.match(await page.locator('.rede-media').first().innerText(), /Picture: A tree\. Artist, CC BY\./);
    await page.click('[data-media=source]');
    await page.click('[data-media=remove]');
    await page.evaluate(() => window.redeMedia.resolve('[[picture: tree]]', {id:'media'}));
    assert.equal(await page.locator('[data-media-input=video]').inputValue(), 'half typed');
    await page.click('[data-media=choose]');
    await page.fill('[data-media-input=video]', 'https://youtu.be/bad'); await page.click('[data-media=add-video]');
    assert.match(await page.locator('.rede-media').last().innerText(), /That isn't a YouTube video/);
    await page.fill('[data-media-input=video]', 'https://youtu.be/abcdefghijk'); await page.click('[data-media=add-video]');
    assert.equal(await page.locator('.rede-media-choices button').count(), 1);
    await page.click('[data-media=watch]'); await page.evaluate(() => window.redeStorage.flush());
    assert.equal(db.studies.media.media['picture:tree'].title, 'A tree');
    assert.equal(db.studies.media.media['video:tree'].id, 'abcdefghijk');
    assert(calls.some(c => c.name === 'rede_open_link' && c.args.url === video.url));
    await page.reload(); await page.waitForSelector('#shell:not([inert])'); await page.click('#tools'); await page.click('#tabs [data-tool=Notes]');
    await page.waitForSelector('[data-media=watch]');
    assert.deepEqual(errors, []);
    if (process.env.REDE_SCREENSHOTS) await page.screenshot({path:path.join(__dirname, '../../../docs/rede/rede-media.png'), fullPage:true});
    console.log('rede media controls, storage, maths and links passed');
  } finally { await browser.close(); }
})().catch(error => {console.error(error); process.exitCode = 1;});

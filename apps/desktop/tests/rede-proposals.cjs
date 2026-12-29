const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const path = require('node:path');

(async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent('<div id="messages"></div>');
    await page.addScriptTag({ path: path.join(__dirname, '../ui/rede-markdown.js') });
    await page.addScriptTag({ path: path.join(__dirname, '../ui/rede-proposals.js') });
    await page.evaluate(() => {
      window.saved = { thread: { id: 'a', title: 'Topic', messages: [{ proposals: [
        { kind: 'note', payload: { title: 'My note', body: '<script>unsafe</script>' } },
        { kind: 'cards', payload: { cards: [{ q: 'Question?', a: 'Answer', why:'Because', hint: 'Hint' }] } },
        { kind: 'note', payload: { title: 'Dismiss me', body: 'Text' } },
      ] }] }, materials: [] };
      window.redeStorage = { flush: async () => { window.disk = JSON.stringify(window.saved); } };
      window.redeNotes = { addedText: () => 'Added' };
      window.redeAddMaterial = (thread, kind, value) => { window.saved.materials.push({ title: thread.title, kind, value }); return { added: 1, skipped: 0 }; };
      window.draw = () => { document.querySelector('#messages').innerHTML = window.redeProposals.html(window.saved.thread, window.saved.thread.messages[0], 0, () => {}); };
      window.draw();
    });
    assert.equal(await page.locator('#messages script').count(), 0);
    await page.locator('.rede-proposal summary').nth(0).click();
    assert.match(await page.locator('.rede-proposal details').nth(0).innerText(), /<script>unsafe<\/script>/);
    await page.locator('.rede-proposal summary').nth(1).click();
    assert.match(await page.locator('.rede-proposal details').nth(1).innerText(), /Answer.*Answer[\s\S]*Why.*Because[\s\S]*Hint.*Hint/);
    await page.locator('[data-proposal="0:0:add"]').dblclick({ force: true });
    await page.waitForFunction(() => window.disk && JSON.parse(window.disk).materials.length === 1);
    await page.locator('[data-proposal="0:1:add"]').click();
    await page.waitForFunction(() => JSON.parse(window.disk).materials.length === 2);
    await page.locator('[data-proposal="0:2:dismiss"]').click();
    await page.waitForFunction(() => JSON.parse(window.disk).thread.messages[0].proposals[2].status === 'dismissed');
    await page.evaluate(() => { window.saved = JSON.parse(window.disk); window.draw(); });
    assert.equal(await page.locator('text=Added').count(), 2);
    assert.equal(await page.locator('text=Dismissed').count(), 1);
    assert.equal(await page.locator('[data-proposal]').count(), 0);
    const saved = await page.evaluate(() => window.saved);
    assert.equal(saved.materials.length, 2);
    assert.equal(saved.materials[0].title, 'My note');
    assert.equal(JSON.parse(saved.materials[1].value)[0].hint, 'Hint');
  } finally { await browser.close(); }
})().catch((error) => { console.error(error); process.exitCode = 1; });

// Startup screen: shown while the workspace opens, gone on success, and never in the way of an error.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const path = require('node:path');
const url = 'file://' + path.join(__dirname, '../ui/rede.html');

(async () => {
  const browser = await chromium.launch();
  try {
    async function start(mode, options = {}) {
      const page = await browser.newPage({ viewport: { width: 1120, height: 660 }, ...options });
      await page.addInitScript((mode) => {
        if (mode === 'demo') return;
        const invoke = () => (mode === 'fails' ? Promise.reject('Database unavailable') : new Promise(() => {}));
        window.__TAURI__ = { core: { invoke }, event: { listen: async () => () => {} } };
      }, mode);
      await page.goto(url);
      return page;
    }

    const [ready, slow, failed, still] = await Promise.all([
      start('demo'),
      start('hangs'),
      start('fails'),
      start('hangs', { reducedMotion: 'reduce' }),
    ]);

    await ready.waitForSelector('#splash', { state: 'detached', timeout: 5000 });
    await ready.fill('#question', 'Ready to type');
    assert.equal(await ready.inputValue('#question'), 'Ready to type');

    await failed.waitForSelector('#splash', { state: 'detached', timeout: 5000 });
    assert.ok(await failed.evaluate(() => !document.getElementById('storage-status').hidden || !!document.querySelector('dialog[open]')), 'the error is visible');

    assert.equal(await still.evaluate(() => getComputedStyle(document.querySelector('#splash path')).animationName), 'none');

    assert.equal(await slow.textContent('#splash [role="status"]'), 'Opening your workspace…');
    assert.equal(await slow.isVisible('#splash button'), false);
    await slow.waitForSelector('#splash button', { state: 'visible', timeout: 12000 });
    assert.equal(await slow.textContent('#splash [role="status"]'), 'Still opening your workspace…');
    // Storage trouble reported after a long wait must clear the screen too.
    await slow.evaluate(() => { document.getElementById('storage-status').hidden = false; });
    await slow.waitForSelector('#splash', { state: 'detached', timeout: 2000 });
    console.log('rede startup screen checks passed.');
  } finally {
    await browser.close();
  }
})().catch((error) => { console.error(error); process.exit(1); });

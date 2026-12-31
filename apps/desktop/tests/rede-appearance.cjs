const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const path = require('node:path');

const db = {revision:1, imported:true, root:{current:'appearance', threads:[], timings:{}}, studies:{}};

(async () => {
  const browser = await chromium.launch();
  try {
    const makePage = async (storageFailure = false) => {
      const page = await browser.newPage({viewport:{width:390,height:844}}), errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.route('**/*', route => {
        const url = new URL(route.request().url());
        return url.origin === 'https://rede.test' ? route.fulfill({path:path.join(__dirname, '../ui', url.pathname)}) : route.abort();
      });
      await page.exposeFunction('bridge', (name, args = {}) => {
        if (name === 'rede_workspace_open') return db;
        if (name === 'rede_workspace_save') { if (args.root) db.root = args.root; Object.assign(db.studies,args.studies || {}); return {revision:++db.revision}; }
        if (name === 'council_view') return {lead:'codex',checker:'codex',agents:[{id:'codex',mode:'automatic'}]};
        if (['list_courses','rede_agent_models','rede_recent_runs','rede_depth_evidence'].includes(name)) return [];
        return null;
      });
      await page.addInitScript(fail => {
        window.__TAURI__ = {core:{invoke:(name,args) => window.bridge(name,args)}};
        if (fail) {
          const original = Storage.prototype.setItem;
          Storage.prototype.setItem = function (key, value) {
            if (key === 'rede.theme.v1') throw new Error('storage disabled');
            return original.call(this, key, value);
          };
        }
      }, storageFailure);
      await page.goto('https://rede.test/rede.html');
      await page.waitForSelector('#shell:not([inert])');
      await page.locator('#expand').click();
      return {page, errors};
    };

    const {page, errors} = await makePage();
    const question = page.locator('#question');
    await question.focus();
    await page.keyboard.type('yo');
    assert.equal(await question.evaluate(el => getComputedStyle(el).outlineStyle), 'none');
    const composer = page.locator('#composer');
    assert.equal(await composer.evaluate(el => getComputedStyle(el).outlineStyle), 'none');
    assert.match(await composer.evaluate(el => getComputedStyle(el).boxShadow), /inset/);
    await question.fill('');
    const button = page.locator('#appearance');
    assert.equal(await button.count(), 1);
    assert.equal(await button.evaluate(el => el.nextElementSibling.id), 'settings');
    assert.match(await button.innerText(), /Appearance\s*Snow/);
    await page.locator('#shell').evaluate(el => { el.inert = true; });
    await button.evaluate(el => el.click());
    assert.equal(await page.locator('.rap-dialog').evaluate(el => el.open), false);
    await page.locator('#shell').evaluate(el => { el.inert = false; });
    await button.click();
    assert.equal(await page.locator('.rap-dialog').isVisible(), true);
    const threads = await page.locator('#tree .thread').count();
    await page.keyboard.press('Control+j');
    await page.keyboard.press('Control+k');
    assert.equal(await page.locator('#tree .thread').count(), threads);
    assert.equal(await page.locator('#modal').evaluate(el => el.open), false);
    assert.equal(await page.locator('.rap-dialog legend').innerText(), 'Theme');
    assert.equal(await page.locator('#rap-snow').isChecked(), true);
    await page.locator('#rap-night').check();
    assert.equal(await page.locator('html').getAttribute('data-theme'), 'night');
    assert.equal(await button.locator('.rap-current').innerText(), 'Night');
    await page.locator('.rap-done').click();
    assert.equal(await page.locator('.rap-dialog').evaluate(el => el.open), false);
    assert.equal(await page.evaluate(() => document.activeElement.id), 'appearance');

    await page.reload();
    await page.waitForSelector('#shell:not([inert])');
    await page.locator('#expand').click();
    assert.equal(await page.locator('html').getAttribute('data-theme'), 'night');
    await page.locator('#appearance').click();
    assert.equal(await page.locator('#rap-night').isChecked(), true);
    await page.locator('#rap-night').focus();
    await page.keyboard.press('ArrowRight');
    assert.equal(await page.locator('#rap-parchment').isChecked(), true);
    assert.equal(await page.locator('html').getAttribute('data-theme'), 'parchment');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.rap-dialog').evaluate(el => el.open), false);
    assert.equal(await page.evaluate(() => document.activeElement.id), 'appearance');

    await page.locator('#appearance').click();
    await page.locator('#rap-system').check();
    await page.emulateMedia({colorScheme:'dark'});
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'night');
    assert.match(await page.locator('.rap-resolved').innerText(), /Currently using Night/);
    await page.emulateMedia({colorScheme:'light'});
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'snow');
    assert.match(await page.locator('.rap-status').innerText(), /Currently using Snow/);
    await page.locator('.rap-done').click();
    assert.deepEqual(errors, []);

    const failed = await makePage(true);
    await failed.page.locator('#appearance').click();
    await failed.page.locator('#rap-night').check();
    assert.equal(await failed.page.locator('html').getAttribute('data-theme'), 'night');
    assert.equal(await failed.page.locator('.rap-status').innerText(), "Your theme changed, but rede couldn't save it on this device.");
    assert.deepEqual(failed.errors, []);
    console.log('appearance picker placement, choices, keyboard, storage and system changes passed');
  } finally {
    await browser.close();
  }
})().catch(error => {console.error(error); process.exitCode = 1;});

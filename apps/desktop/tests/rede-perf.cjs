const path = require('node:path');
const { pathToFileURL } = require('node:url');

const fixtureUrl = pathToFileURL(path.join(__dirname, 'fixtures/rede-large.mjs')).href;
const repeats = Math.max(3, Number(process.env.REDE_PERF_REPEATS || 5));
const largeArgs = {
  courses: Number(process.env.REDE_PERF_COURSES || 40),
  chats: Number(process.env.REDE_PERF_CHATS || 600),
  messages: Number(process.env.REDE_PERF_MESSAGES || 30000),
  notes: Number(process.env.REDE_PERF_NOTES || 1500),
  cards: Number(process.env.REDE_PERF_CARDS || 6000),
};

function stats(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return {
    median: Number(sorted[Math.floor((sorted.length - 1) * 0.5)].toFixed(2)),
    p95: Number(sorted[Math.ceil(sorted.length * 0.95) - 1].toFixed(2)),
    worst: Number(sorted.at(-1).toFixed(2)),
  };
}

async function oneRun(browser, data, label) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const calls = [];
  await page.route('https://rede.test/**', (route) => {
    const url = new URL(route.request().url());
    return route.fulfill({ path: path.join(__dirname, '../ui', url.pathname) });
  });
  await page.addInitScript(({ data }) => {
    let revision = 0;
    window.perfCalls = [];
    window.__TAURI__ = { core: { invoke: async (name, args = {}) => {
      if (name === 'rede_workspace_open') return { root: data.root, studies: data.studies, imported: true, revision };
      if (name === 'rede_workspace_save') {
        const bytes = new TextEncoder().encode(JSON.stringify(args)).byteLength;
        window.perfCalls.push({ name, bytes });
        revision++;
        return { revision };
      }
      if (name === 'list_courses') return data.courses;
      if (name === 'council_view') return { lead: 'codex', checker: 'codex', agents: [{ id: 'codex', mode: 'automatic' }] };
      if (name === 'rede_agent_models') return [];
      if (name === 'rede_conversation_search') return [{ courseId: data.courses[0]?.id || '', snippet: 'search token in a stored reply' }];
      if (name === 'disable_close_confirmation' || name === 'enable_close_confirmation') return;
      throw Error(`Unstubbed bridge call ${name}`);
    } } };
  }, { data });

  const startupStart = performance.now();
  await page.goto('https://rede.test/rede.html');
  await page.waitForFunction(() => {
    const shell = document.querySelector('#shell');
    return shell && !shell.inert && document.querySelector('#crumb')?.textContent.trim();
  });
  const startup = performance.now() - startupStart;

  const timings = { startup, saves: [], savePayloadBytes: [], composer: [], chat20: [], chat200: [], chat1000: [], courseSwitch: [], notesOpen: [], search: [] };
  const matching = (min, max) => data.root.threads.find((t) => t.messages.length >= min && t.messages.length <= max);
  for (const [labelSize, min, max] of [['chat20', 1, 50], ['chat200', 100, 400], ['chat1000', 800, 1200]]) {
    const target = matching(min, max);
    if (!target) continue;
    const t0 = performance.now();
    await page.locator(`[data-thread="${target.id}"]`).click();
    timings[labelSize].push(performance.now() - t0);
  }
  const courseTargets = data.root.threads.slice(0, 2);
  if (courseTargets.length > 1) {
    const t0 = performance.now();
    await page.locator(`[data-thread="${courseTargets[1].id}"]`).click();
    timings.courseSwitch.push(performance.now() - t0);
  }
  const input = page.locator('#question');
  const typed = `Draft sample ${label}`;
  const c0 = performance.now();
  await input.fill(typed);
  timings.composer.push(performance.now() - c0);
  const s0 = performance.now();
  await page.evaluate(() => window.redeStorage.flush());
  timings.saves.push(performance.now() - s0);
  const latest = await page.evaluate(() => window.perfCalls.at(-1));
  if (latest) timings.savePayloadBytes.push(latest.bytes);

  const n0 = performance.now();
  await page.click('#tools');
  await page.waitForSelector('#document article h2');
  timings.notesOpen.push(performance.now() - n0);
  const q0 = performance.now();
  await page.click('#search');
  await page.fill('#query', 'search token');
  await page.waitForSelector('#history-results button', { timeout: 3000 }).catch(() => {});
  timings.search.push(performance.now() - q0);
  calls.push(...(await page.evaluate(() => window.perfCalls)));
  await page.close();
  return timings;
}

(async () => {
  let chromium;
  try {
    ({ chromium } = require('playwright'));
  } catch (error) {
    throw Error(`Playwright is unavailable: ${error.message}`);
  }
  const { makeWorkspace } = await import(fixtureUrl);
  const browser = await chromium.launch({ headless: true });
  try {
    const results = { browser: browser.version(), repeats, scales: {} };
    for (const [label, args] of [['small', { courses: 4, chats: 12, messages: 1320, notes: 30, cards: 120 }], ['large', largeArgs]]) {
      const data = makeWorkspace(args);
      const byMetric = {};
      for (let i = 0; i < repeats; i++) {
        const run = await oneRun(browser, data, label);
        for (const [name, value] of Object.entries(run)) (byMetric[name] ||= []).push(...value instanceof Array ? value : [value]);
      }
      results.scales[label] = Object.fromEntries(Object.entries(byMetric).map(([name, values]) => [name, { ...stats(values), samples: values.length }]));
    }
    const rows = [];
    for (const [scale, metrics] of Object.entries(results.scales))
      for (const [metric, values] of Object.entries(metrics)) rows.push({ scale, metric, median: values.median, p95: values.p95, worst: values.worst, samples: values.samples });
    console.table(rows);
    console.log(JSON.stringify(results, null, 2));
    const limits = { startup: ['REDE_PERF_MAX_STARTUP_MS', 15000], search: ['REDE_PERF_MAX_SEARCH_MS', 5000], saves: ['REDE_PERF_MAX_SAVE_MS', 20000], chat1000: ['REDE_PERF_MAX_CHAT1000_MS', 15000] };
    for (const [metric, [env, fallback]] of Object.entries(limits)) {
      const limit = Number(process.env[env] || fallback);
      const observed = results.scales.large[metric]?.p95;
      if (observed > limit) {
        console.error(`${metric} p95 ${observed} ms exceeded ${env}=${limit} ms`);
        process.exitCode = 1;
      }
    }
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(`rede-perf could not complete: ${error.message}`);
  if (/playwright|executable|browser|chromium/i.test(error.message)) console.error('Browser measurement was unavailable here. Run node --check apps/desktop/tests/rede-perf.cjs here; run this script on a machine with Playwright Chromium installed.');
  process.exitCode = 1;
});

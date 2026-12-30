import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
const dir = new URL('../ui/', import.meta.url);
const source = readFileSync(new URL('rede-theme.js', dir), 'utf8');
function setup(saved, throws = false, invoke) {
  const handlers = {}, events = [], media = { matches: false, addEventListener: (_, fn) => { handlers.media = fn; } };
  const document = { documentElement: { dataset: {} } };
  const window = { matchMedia: () => media, addEventListener: (name, fn) => { handlers[name] = fn; }, dispatchEvent: event => events.push(event) };
  window.top = window;
  if (invoke) window.__TAURI__ = {core: {invoke}};
  const localStorage = { getItem() { if (throws) throw Error(); return saved; }, setItem(_, value) { if (throws) throw Error(); saved = value; } };
  class CustomEvent { constructor(type, options) { this.type = type; this.detail = options.detail; } }
  runInNewContext(source, {window, document, localStorage, CustomEvent, Promise});
  return {api: window.redeTheme, document, media, handlers, events};
}
test('theme preference, storage and system changes', () => {
  for (const value of [null, 'bad']) assert.equal(setup(value).api.current(), 'snow');
  const broken = setup(null, true); assert.equal(broken.api.set('night'), false); assert.equal(broken.api.current(), 'night');
  const x = setup(null); assert.equal(x.api.set('system'), true); assert.equal(x.api.preference(), 'system');
  x.media.matches = true; x.handlers.media(); assert.equal(x.document.documentElement.dataset.theme, 'night');
  assert.equal(x.events.at(-1).detail.preference, 'system'); assert.equal(x.events.at(-1).detail.theme, 'night');
  x.handlers.storage({key:'rede.theme.v1', newValue:'parchment'}); assert.equal(x.api.current(), 'parchment');
  x.media.matches = false; x.handlers.media(); assert.equal(x.api.current(), 'parchment');
  x.handlers.storage({key:null, newValue:null, storageArea:{}}); assert.equal(x.api.current(), "parchment");
  x.handlers.storage({key:null, newValue:null}); assert.equal(x.api.current(), "snow");
});
test('native saves run in order even if the first save fails', async () => {
  const calls = [];
  let rejectFirst;
  const first = new Promise((_, reject) => { rejectFirst = reject; });
  const {api} = setup('snow', false, (name, choice) => {
    calls.push([name, choice.theme]);
    if (calls.length === 1) return first;
  });
  api.set('night');
  api.set('summit');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, [['rede_set_theme', 'snow']]);
  rejectFirst(new Error('storage unavailable'));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls.map(call => call[1]), ['snow', 'night', 'summit']);
});
test('all themes define the Snow variables and meet palette contrast', () => {
  const css = readFileSync(new URL('rede-theme.css', dir), 'utf8');
  const palettes = ['snow', 'night', 'parchment', 'summit'].map(name => Object.fromEntries(
    [...css.matchAll(/^((?::root, )?\[data-theme=[^{]*)\{([^}]*)\}/gm)]
      .filter(block => block[1].trim().split(', ').includes(`[data-theme=${name}]`))
      .flatMap(block => [...block[2].matchAll(/--([\w-]+):\s*([^;]+);/g)].map(m => [m[1], m[2]]))));
  assert.ok(Object.keys(palettes[0]).length > 60);
  const lum = hex => { const c = hex.slice(1).match(/../g).slice(0,3).map(v => { const n = parseInt(v,16)/255; return n <= .04045 ? n/12.92 : ((n+.055)/1.055)**2.4; }); return c[0]*.2126+c[1]*.7152+c[2]*.0722; };
  const ratio = (a,b) => { a=lum(a); b=lum(b); return (Math.max(a,b)+.05)/(Math.min(a,b)+.05); };
  for (const p of palettes) {
    assert.deepEqual(Object.keys(p).sort(), Object.keys(palettes[0]).sort());
    for (const bg of ['surface','paper','panel','rail','soft','active']) for (const [fg,min] of [['ink',7],['muted-strong',4.5],['accent-text',4.5],['accent',4.5],['sky',4.5],['gold',4.5],['error',4.5],['success',4.5],['warning',4.5],['control',3],['focus',3]]) assert.ok(ratio(p[fg],p[bg]) >= min, `${fg} on ${bg}`);
    assert.ok(ratio(p['on-accent'],p.accent) >= 4.5);
    assert.ok(ratio(p.selection,p.paper) >= 7);
    for (const bg of ['good-tint','bad-tint']) assert.ok(ratio(p.ink,p[bg]) >= 7, `ink on ${bg}`);
    assert.ok(ratio(p.success,p['good-tint']) >= 4.5);
    assert.ok(ratio(p.error,p['bad-tint']) >= 4.5);
  }
});
test('component styles do not contain literal colours', () => {
  for (const file of readdirSync(dir).filter(name => /^rede.*\.css$/.test(name) && !['rede-theme.css', 'rede-appearance.css'].includes(name))) {
    const css = readFileSync(new URL(file, dir), 'utf8');
    const declarations = [...css.matchAll(/:\s*([^;{}]+);/g)].map(m => m[1]).join(' ');
    assert.doesNotMatch(declarations, /#[\da-f]{3,8}\b|rgba?\(/i, file);
  }
});

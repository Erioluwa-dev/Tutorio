import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../ui/rede-media.js', import.meta.url), 'utf8');
const notes = readFileSync(new URL('../ui/rede-notes.js', import.meta.url), 'utf8');
function setup(study = {notes: []}, invoke = async () => []) {
  const window = {dispatchEvent() {}, __TAURI__: {core: {invoke}}, redeStorage: {getStudy: () => structuredClone(study), setStudy: (_, value) => { study = structuredClone(value); }}};
  const context = vm.createContext({window, document:{addEventListener() {}}, TextEncoder, console, CustomEvent: class { constructor(type, options) { this.type = type; this.detail = options.detail; } }});
  vm.runInContext(notes, context); vm.runInContext(source, context);
  return {media:window.redeMedia, study:() => study};
}
const picture = {data:'data:image/png;base64,YQ==', title:'<Tree>', page:'https://example.test/a', credit:'A & B', license:'CC BY'};
test('media HTML escapes values and rejects unsafe images', () => {
  const {media} = setup();
  const marker = {kind:'picture', words:' A "tree" '};
  const html = media.html(marker, {media:{'picture:a "tree"':picture}});
  assert.match(html, /&lt;Tree&gt;/); assert.match(html, /A &amp; B/); assert.doesNotMatch(html, /<Tree>/);
  assert.match(media.html(marker, {media:{'picture:a "tree"':{...picture, data:'data:image/svg+xml;base64,YQ=='}}}), /Find a picture/);
  assert.match(media.html({kind:'video', words:'<topic>'}, {}), /&lt;topic&gt;/);
});
test('resolve stores validated pictures under normalized keys without overwriting edits', async () => {
  let finish; const pending = new Promise(r => {finish = r;});
  const {media, study} = setup({notes:[{body:'[[picture: Tree ]]', title:'edited'}]}, () => pending);
  const work = media.resolve('[[picture: Tree ]]', {id:'t'}); finish([picture]); await work;
  assert.equal(study().notes[0].title, 'edited'); assert.equal(study().media['picture:tree'].title, '<Tree>');
});
test('resolve drops unused entries at the limit and rejects large images', async () => {
  const entries = Object.fromEntries(Array.from({length:12}, (_, i) => [`picture:old${i}`, picture]));
  const {media, study} = setup({notes:[{body:'[[picture: new]]'}], media:entries}, async () => [picture]);
  await media.resolve('[[picture: new]]', 't');
  assert.equal(Object.keys(study().media).length, 12); assert.ok(study().media['picture:new']);
  const huge = {...picture, data:'data:image/png;base64,' + 'A'.repeat(310000)};
  const other = setup({notes:[{body:'[[picture: huge]]'}]}, async () => [huge]);
  await other.media.resolve('[[picture: huge]]', 't'); assert.equal(other.study().media, undefined);
});
test('failed lookups never reject', async () => {
  const {media} = setup({notes:[{body:'[[picture: x]]'}]}, async () => { throw Error('busy'); });
  await assert.doesNotReject(media.resolve('[[picture: x]]', 't'));
});

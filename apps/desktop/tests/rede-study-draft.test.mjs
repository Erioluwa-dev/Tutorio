import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
const window = {addEventListener() {}};
vm.runInNewContext(readFileSync(new URL('../ui/rede-study.js', import.meta.url), 'utf8'), {window});
test('study saves preserve unseen drafts but allow a loaded draft to be removed', () => {
  const latest = {draft:{token:'new', body:'new text'}};
  const state = {};
  window.redeGuardStudyDraft(state, latest, JSON.stringify(null));
  assert.equal(state.draft.body, 'new text');
  const discarded = {};
  window.redeGuardStudyDraft(discarded, latest, JSON.stringify(latest.draft));
  assert.equal(discarded.draft, undefined);
  const stale = {draft:{token:'old'}};
  window.redeGuardStudyDraft(stale, latest, JSON.stringify(stale.draft));
  assert.equal(stale.draft.token, 'new');
});

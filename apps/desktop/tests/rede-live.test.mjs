import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const context = { window: {}, TextEncoder };
vm.runInNewContext(readFileSync(new URL('../ui/rede-live.js', import.meta.url), 'utf8'), context);
const { apply } = context.window.redeLive;
const event = (seq, kind, extra = {}, attempt = 1) => ({ requestId: 'one', attempt, seq, kind, ...extra });

test('ordered deltas, duplicate and stale events', () => {
  const b = {};
  apply(b, event(1, 'delta', { text: 'one' }));
  apply(b, event(1, 'delta', { text: 'duplicate' }));
  apply(b, event(2, 'delta', { text: ' two' }));
  assert.equal(b.text, 'one two');
  apply(b, event(1, 'reset', {}, 2));
  apply(b, event(3, 'delta', { text: 'stale' }));
  apply(b, event(2, 'delta', { text: 'new' }, 2));
  assert.equal(b.text, 'new');
});
test('gap and limit hide previews until a new attempt', () => {
  const b = {};
  apply(b, event(1, 'delta', { text: 'first' }));
  apply(b, event(3, 'delta', { text: 'missing' }));
  apply(b, event(4, 'delta', { text: 'later' }));
  assert.equal(b.text, '');
  assert.equal(b.invalid, true);
  apply(b, event(1, 'reset', {}, 2));
  apply(b, event(2, 'delta', { text: 'é'.repeat(262145) }, 2));
  assert.equal(b.text, '');
  assert.equal(b.invalid, true);
});
test('reset clears text, and finished requests ignore events', () => {
  const b = {};
  apply(b, event(1, 'delta', { text: 'old' }));
  apply(b, event(2, 'reset'));
  assert.equal(b.text, '');
  b.ended = true;
  apply(b, event(3, 'delta', { text: 'late' }));
  assert.equal(b.text, '');
});

test('accepts sequence numbers starting at zero', () => {
  const b = {};
  apply(b, event(0, 'delta', { text: 'first' }));
  apply(b, event(1, 'delta', { text: ' second' }));
  assert.equal(b.text, 'first second');
});

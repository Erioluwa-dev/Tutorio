import test from 'node:test';
import assert from 'node:assert/strict';
globalThis.window = {};
await import('../ui/rede-depth.js');
const { plan, evidence, sample } = window.redeDepth;
const thread = { course: 'cs', title: 'Binary search trees' };
const trees = { id: 'a', title: thread.title, mastery: 'PROFICIENT', transferCorrect: true };
const recursion = { id: 'b', title: 'Recursion', mastery: 'REGRESSED' };
const step = (depth, prompt, action = 'send', records = []) =>
  plan({ thread: { ...thread, depth }, action, prompt, evidence: records });
test('unknown ability starts at understanding and asks before an extension', () => {
  const first = step(null, 'Explain this');
  assert.equal(first.level, 2);
  const offer = step(first, 'That makes sense');
  assert.ok(offer.offer);
  assert.equal(offer.level, first.level);
  const next = step(offer, '', 'accept');
  assert.equal(next.level, 3);
  assert.ok(next.detour);
  assert.equal(step(next, '', 'return').level, 2);
  assert.equal(step(offer, 'Stay here').offer, false);
});
test('requesting proof, struggling and resuming preserves the original objective', () => {
  const proof = step(null, 'Show me the proof now');
  assert.equal(proof.level, 4);
  assert.equal(proof.offer, false);
  const help = step(proof, 'I am stuck. Explain it more simply.');
  assert.equal(help.level, 3);
  assert.match(sample(help), /unpack/);
  assert.equal(step(help, 'Back to the lesson').level, 2);
  assert.equal(step(help, '', 'example').level, 3);
});
test('course context selects one concept and can never be written back', () => {
  const data = Object.freeze([Object.freeze(trees), Object.freeze(recursion)]);
  const a = step(null, 'Explain binary search trees', 'send', data);
  assert.equal(a.level, 3);
  assert.equal(a.offer, true);
  const b = step(a, 'What is recursion?', 'send', data);
  assert.equal(b.id, 'b');
  assert.equal(b.level, 1);
  assert.equal(step(b, 'Compare recursion and binary search trees', 'send', data).id, '');
  assert.equal(step(null, '', 'send', [{ ...trees, transferCorrect: false }]).offer, false);
  assert.equal(step(a, '', 'send', []).level, 2);
});
test('pins, limits, negative requests and course changes are respected', () => {
  const fixed = plan({ thread: { ...thread, depthMode: '5' }, prompt: 'Explain', evidence: [recursion] });
  assert.equal(fixed.level, 5);
  assert.equal(fixed.offer, false);
  let n = step(null, 'Do not go deeper');
  assert.equal(n.level, 2);
  for (let i = 0; i < 8; i++) n = step(n, '', 'deeper');
  assert.equal(n.level, 5);
  assert.equal(plan({ thread: { ...thread, depth: n, course: 'math' } }).level, 2);
  for (let i = 0; i < 8; i++) n = step(n, '', 'simplify');
  assert.equal(n.level, 1);
});
test('unavailable evidence is neutral and request scope is course only', async () => {
  let calls = 0;
  window.__TAURI__ = {
    core: {
      invoke: async (cmd, args) => {
        calls++;
        assert.equal(cmd, 'rede_depth_evidence');
        assert.deepEqual(args, { courseId: 'cs' });
        throw Error('unavailable');
      },
    },
  };
  assert.deepEqual(await evidence({}), []);
  assert.deepEqual(await evidence(thread), []);
  assert.equal(calls, 1);
});
test('a fresh lesson recalls a deliberate choice only for the same course and unchanged evidence', () => {
  const preferences = {};
  const teach = (data = thread, item = trees, action = 'send') =>
    plan({ thread: data, preferences, evidence: [item], action });
  window.redeDepth.remember(preferences, teach(thread, trees, 'simplify'));
  assert.equal(teach().level, 2);
  assert.equal(teach({ ...thread, course: 'math' }).level, 3);
  assert.equal(teach({ ...thread, depthMode: '5' }).level, 5);
  assert.equal(teach(thread, { ...trees, mastery: 'REGRESSED' }).level, 1);
  window.redeDepth.remember(preferences, teach(thread, trees, 'deeper'));
  assert.equal(teach().level, 2);
});

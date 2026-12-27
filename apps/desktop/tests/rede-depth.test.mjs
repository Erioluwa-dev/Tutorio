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
test('changing topics during an extension starts the new topic without carrying the detour', () => {
  const first = step(null, 'Explain binary search trees', 'send', [trees, recursion]);
  const extension = step(first, '', 'accept', [trees, recursion]);
  assert.equal(extension.detour, true);
  const changed = step(extension, 'Now teach recursion', 'send', [trees, recursion]);
  assert.equal(changed.id, recursion.id);
  assert.equal(changed.level, 1);
  assert.equal(changed.detour, false);
  assert.equal(step(changed, '', 'return', [trees, recursion]).level, 1);
});
test('teaching choices only change local preferences and never mutate course evidence', () => {
  const data = Object.freeze([Object.freeze({ ...trees, prerequisites: Object.freeze([]), misconceptions: Object.freeze([]) })]);
  const before = JSON.stringify(data);
  const prefs = {};
  let depth = plan({ thread, evidence: data, prompt: 'Explain binary search trees' });
  for (const action of ['simplify', 'example', 'deeper', 'return', 'stay', 'proof']) {
    depth = plan({ thread: { ...thread, depth }, evidence: data, action, preferences: prefs });
    window.redeDepth.remember(prefs, depth);
  }
  const fixed = plan({ thread: { ...thread, depthMode: '4' }, evidence: data });
  assert.equal(fixed.level, 4);
  assert.equal(JSON.stringify(data), before);
  assert.equal(data[0].mastery, 'PROFICIENT');
  const regressed = step(null, 'Explain recursion', 'send', [recursion]);
  assert.match(regressed.instruction, /Do not assume a particular prerequisite gap or misconception/);
});
test('saved choices for two courses remain separate', () => {
  const preferences = {};
  const math = { ...thread, course: 'math' };
  const make = (courseThread, action = 'send') => plan({ thread: courseThread, preferences, evidence: [trees], action });
  window.redeDepth.remember(preferences, make(thread, 'simplify'));
  window.redeDepth.remember(preferences, make(math, 'stay'));
  assert.equal(make(thread).level, 2);
  assert.equal(make(math).level, 3);
  assert.equal(make(math).declined, true);
  assert.equal(make(thread).declined, false);
});
test('everyday words and exam jargon never pick an unrelated topic', () => {
  const records = ['Sets', 'Stacks and queues', 'Binary search trees'].map((title, i) => ({ ...trees, id: 'x' + i, title }));
  const topic = (prompt) => plan({ thread: { course: 'c', title: 'New chat' }, evidence: records, prompt }).id;
  assert.equal(topic('I set the value wrongly'), '');
  assert.equal(topic('How many marks is an SAQ worth?'), '');
  assert.equal(topic('Explain sets'), 'x0');
  assert.equal(topic('BST insertion'), 'x2');
  assert.equal(topic('explain a stack and queue'), 'x1');
  assert.equal(plan({ thread, evidence: records, prompt: 'No need for an example' }).request, 'stay');
});

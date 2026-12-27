import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
globalThis.window = {};
await import('../ui/rede-depth.js');
const cases = JSON.parse(readFileSync(new URL('./fixtures/rede-depth-cases.json', import.meta.url)));
const records = [
  { id: 'trees', title: 'Binary search trees' },
  { id: 'recursion', title: 'Recursion' },
  { id: 'photo', title: 'Photosynthesis' },
  { id: 'prob', title: 'Probability' },
];
test('labelled depth evaluation', () => {
  const results = cases.map((item) => {
    const result = window.redeDepth.plan({ thread: { course: 'eval', title: 'Recursion' }, prompt: item.message, evidence: records });
    const blank = window.redeDepth.plan({ thread: { course: 'eval', title: '' }, prompt: item.message, evidence: records });
    const topic = blank.id || (result.id ? 'none' : 'ambiguous');
    return { ...item, actualTopic: topic, actualRequest: result.request };
  });
  for (const split of ['tune', 'holdout']) {
    const group = results.filter((r) => r.split === split);
    const topics = group.filter((r) => r.topic === r.actualTopic).length;
    const requests = group.filter((r) => r.request === r.actualRequest).length;
    assert.ok(topics >= (split === 'tune' ? 61 : 20), `${split} topic score regressed`);
    assert.ok(requests >= (split === 'tune' ? 63 : 21), `${split} request score regressed`);
    console.log(`${split}: topic ${topics}/${group.length}; request ${requests}/${group.length}`);
    for (const r of group.filter((r) => r.topic !== r.actualTopic || r.request !== r.actualRequest))
      console.log(`  ${JSON.stringify(r.message)}: topic ${r.actualTopic} (expected ${r.topic}), request ${r.actualRequest} (expected ${r.request})`);
  }
  assert.equal(cases.length >= 80, true);
  assert.equal(cases.filter((c) => c.split === 'holdout').length, cases.length / 4);
});

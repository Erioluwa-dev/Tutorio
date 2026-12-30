import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../ui/rede.js', import.meta.url), 'utf8');
function load(name) {
  const match = source.match(new RegExp(`  function ${name}\\([^]*?\\n  }`));
  assert.ok(match, `${name} exists`);
  return runInNewContext(`(${match[0]})`);
}
const plain = (value) => JSON.parse(JSON.stringify(value));

test('history excludes failed exchanges and keeps other messages', () => {
  const history = load('chatHistory');
  const messages = [
    { role: 'user', text: 'first' }, { role: 'assistant', text: 'answer' },
    { role: 'user', text: 'failed' }, { role: 'assistant', error: true, text: 'error' },
    { role: 'user', text: 'next' }, { role: 'assistant', text: 'reply' },
    { role: 'assistant', error: true, text: 'orphan' },
  ];
  assert.deepEqual(plain(history(messages)), [messages[0], messages[1], messages[4], messages[5]]);
  assert.equal(messages.length, 7);
});

test('activity retains running jobs and the 50 newest finished jobs', () => {
  const prune = load('pruneJobs');
  const jobs = Array.from({ length: 60 }, (_, i) => ({ id: i, end: i + 1 }));
  jobs.splice(5, 0, { id: 'running' });
  prune(jobs);
  assert.equal(jobs.length, 51);
  assert.ok(jobs.some((job) => job.id === 'running'));
  assert.deepEqual(jobs.filter((job) => job.end).map((job) => job.id), Array.from({ length: 50 }, (_, i) => i + 10));
});

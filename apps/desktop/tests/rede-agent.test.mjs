import test from 'node:test';
import assert from 'node:assert/strict';

globalThis.window = {};
await import('../ui/rede-agent.js');

test('browser preview cannot invoke agents', async () => {
  await assert.rejects(window.redeSend({ agent: 'Codex', prompt: 'Hello' }), /desktop app/);
});

test('maps choices into native arguments and forwards only recent text', async () => {
  const calls = [];
  window.__TAURI__ = { core: { invoke(command, args) {
    calls.push({ command, args });
    return 'answer';
  } } };
  const history = Array.from({length: 33}, (_, i) => ({ role: 'user', text: String(i), secret: true }));
  const reply = await window.redeSend({ agent: 'Claude Code', model: 'Opus', effort: 'High', prompt: 'Hello', history });
  assert.equal(reply, 'answer');
  assert.equal(calls[0].command, 'rede_chat');
  const args = calls[0].args;
  assert.equal(args.agent, 'claude');
  assert.equal(args.model, 'opus');
  assert.equal(args.effort, 'high');
  assert.equal(args.history.length, 32);
  assert.deepEqual(args.history[0], { role: 'user', text: '1' });
  await window.redeSend({ agent: 'Codex', prompt: 'Hello' });
  assert.equal(calls[1].args.model, null);
  assert.equal(calls[1].args.effort, 'auto');
  await assert.rejects(window.redeSend({ agent: 'OpenCode', effort: 'Low', prompt: 'Hi' }));
  await assert.rejects(window.redeSend({ agent: 'Codex', model: '--invalid', prompt: 'Hi' }));
  assert.equal(calls.length, 2);
});

test('uses visible cached model IDs once without rewriting them', async () => {
  window.__TAURI__ = { core: { invoke(command, args) {
    return command === 'rede_codex_models' ? ['Model-A', 'Model-A'] : args.model;
  } } };
  await window.redeLoadModels();
  assert.deepEqual(window.redeAgents.Codex.models, ['Auto', 'Model-A']);
  assert.equal(await window.redeSend({ agent: 'Codex', model: 'Model-A', prompt: 'Hi' }), 'Model-A');
});

test('only cancels the requested native chat', async () => {
  const calls = [];
  window.__TAURI__ = { core: { invoke(command, args) {
    calls.push([command, args.requestId]);
    return command === 'rede_cancel';
  } } };
  await window.redeSend({ agent: 'Codex', prompt: 'Hello', requestId: 'run-1' });
  assert.equal(await window.redeCancel('run-1'), true);
  assert.equal(await window.redeCancel(''), false);
  assert.deepEqual(calls, [['rede_chat', 'run-1'], ['rede_cancel', 'run-1']]);
  delete window.__TAURI__;
  assert.equal(await window.redeCancel('run-1'), false);
});

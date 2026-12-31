import test from 'node:test';
import assert from 'node:assert/strict';

globalThis.window = {};
await import('../ui/rede-agent.js');

test('browser preview cannot invoke agents', async () => {
  await assert.rejects(window.redeSend({ agent: 'Codex', prompt: 'Hello' }), /desktop app/);
});

test('maps choices into native arguments and forwards only recent text', async () => {
  const calls = [];
  const catalogues = {
    claude: ['claude-custom/Opus', 'claude-sonnet-5'],
    codex: ['codex-custom/Reasoner'],
    opencode: ['provider/model:variant'],
  };
  window.__TAURI__ = { core: { invoke(command, args) {
    calls.push({ command, args });
    if (command === 'rede_agent_models') return catalogues[args.agent];
    return 'answer';
  } } };
  await Promise.all(['claude', 'codex', 'opencode'].map(window.redeRefreshModels));
  const history = Array.from({length: 33}, (_, i) => ({ role: 'user', text: String(i), secret: true }));
  const reply = await window.redeSend({ agent: 'Claude Code', model: 'claude-custom/Opus', effort: 'High', prompt: 'Hello', history });
  assert.equal(reply, 'answer');
  const args = calls.find(({ command }) => command === 'rede_chat').args;
  assert.equal(args.agent, 'claude');
  assert.equal(args.model, 'claude-custom/Opus');
  assert.equal(args.effort, 'high');
  assert.equal(args.history.length, 32);
  assert.deepEqual(args.history[0], { role: 'user', text: '1' });
  await window.redeSend({ agent: 'Codex', prompt: 'Hello' });
  let chats = calls.filter(({ command }) => command === 'rede_chat');
  assert.equal(chats[1].args.model, null);
  assert.equal(chats[1].args.effort, 'auto');
  await window.redeSend({ agent: 'OpenCode', model: 'provider/model:variant', prompt: 'Hello' });
  chats = calls.filter(({ command }) => command === 'rede_chat');
  assert.equal(chats[2].args.model, 'provider/model:variant');
  await assert.rejects(window.redeSend({ agent: 'OpenCode', effort: 'Low', prompt: 'Hi' }));
  await assert.rejects(window.redeSend({ agent: 'Codex', model: '--invalid', prompt: 'Hi' }));
  assert.equal(chats.length, 3);
});

test('discovers exact model IDs for each supported provider and removes duplicates', async () => {
  const calls = [];
  window.__TAURI__ = { core: { invoke(command, args) {
    calls.push([command, args]);
    return ['Model-A', 'Model-A', '', null, 'vendor/model-B'];
  } } };
  await window.redeLoadModels();
  assert.deepEqual(calls.map(([command, args]) => [command, args.agent]), [
    ['rede_agent_models', 'claude'],
    ['rede_agent_models', 'opencode'],
    ['rede_agent_models', 'codex'],
  ]);
  for (const agent of ['Claude Code', 'OpenCode', 'Codex']) {
    assert.deepEqual(window.redeAgents[agent].models, ['Auto', 'Model-A', 'vendor/model-B']);
  }
});

test('keeps the previous catalogue when model discovery fails', async () => {
  window.__TAURI__ = { core: { invoke() { throw new Error('not installed'); } } };
  const before = [...window.redeAgents.Codex.models];
  assert.deepEqual(await window.redeRefreshModels('codex'), before);
  assert.deepEqual(window.redeAgents.Codex.models, before);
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

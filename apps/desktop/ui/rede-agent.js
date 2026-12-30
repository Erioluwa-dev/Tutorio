(() => {
  const efforts = ['Auto', 'Low', 'High'];
  const providers = {
    'Claude Code': { id: 'claude', models: ['Auto', 'Sonnet', 'Opus'], efforts },
    Codex: { id: 'codex', models: ['Auto', 'gpt-5.4', 'gpt-5.3-codex'], efforts },
    OpenCode: { id: 'opencode', models: ['Auto', 'openai/gpt-5.4', 'anthropic/claude-sonnet-4-6'], efforts: ['Auto'] },
    Antigravity: { id: 'antigravity', models: ['Auto', 'gemini-4-neon-high', 'gemini-4-carbon-medium'], efforts },
  };
  window.redeAgents = providers;
  window.redeLoadModels = async () => {
    const invoke = window.__TAURI__?.core?.invoke;
    if (!invoke) return;
    try {
      const models = await invoke('rede_codex_models');
      if (models?.length) providers.Codex.models = ['Auto', ...new Set(models)];
    } catch {
      // A fresh CLI installation may have no local catalogue yet.
    }
  };
  window.redeCancel = async (requestId) => {
    const invoke = window.__TAURI__?.core?.invoke;
    if (!invoke || typeof requestId !== 'string' || !requestId.trim()) return false;
    return invoke('rede_cancel', { requestId });
  };
  window.redeSend = async ({ requestId = null, agent, model = 'Auto', effort = 'Auto', prompt, history = [], threadId = null, includeProposals = false }) => {
    const invoke = window.__TAURI__?.core?.invoke;
    if (!invoke) throw new Error('Open the desktop app to use your local agents.');
    const provider = providers[agent];
    if (!provider?.models?.includes(model) || !provider.efforts.includes(effort)) {
      throw new Error('Check the selected agent, model and effort.');
    }
    return invoke('rede_chat', {
      requestId,
      threadId, includeProposals,
      agent: provider.id,
      model: model === 'Auto' ? null : provider.id === 'claude' ? model.toLowerCase() : model,
      effort: effort.toLowerCase(),
      prompt,
      history: history.slice(-32).map(({ role, text }) => ({
        role: ['user', 'learner'].includes(role) ? 'user' : 'assistant',
        text,
      })),
    });
  };
})();

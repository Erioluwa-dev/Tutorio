(() => {
  const efforts = ['Auto', 'Low', 'High'];
  const providers = {
    'Claude Code': { id: 'claude', models: ['Auto'], efforts },
    Codex: { id: 'codex', models: ['Auto'], efforts },
    OpenCode: { id: 'opencode', models: ['Auto'], efforts: ['Auto'] },
    Antigravity: { id: 'antigravity', models: ['Auto', 'gemini-4-neon-high', 'gemini-4-carbon-medium'], efforts },
  };
  window.redeAgents = providers;
  function modelStatus(provider, status) {
    provider.modelStatus = status;
    window.dispatchEvent?.(new CustomEvent('rede:models-changed', { detail: { agent: provider.id } }));
  }
  window.redeRefreshModels = async (agent) => {
    const invoke = window.__TAURI__?.core?.invoke;
    const provider = Object.values(providers).find((item) => item.id === agent);
    if (!invoke || !provider || provider.id === 'antigravity') return [];
    if (provider.modelStatus === 'loading') return provider.models;
    modelStatus(provider, 'loading');
    let models;
    try {
      models = await invoke('rede_agent_models', { agent });
    } catch {
      // Keep the last list if the desktop bridge is unavailable.
    }
    const ids = Array.isArray(models) ? models.filter((id) => typeof id === 'string' && id && id !== 'Auto') : [];
    if (ids.length) provider.models = ['Auto', ...new Set(ids)];
    modelStatus(provider, ids.length ? 'ready' : 'failed');
    return provider.models;
  };
  window.redeLoadModels = () => Promise.all(['claude', 'opencode', 'codex'].map(window.redeRefreshModels));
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
      model: model === 'Auto' ? null : model,
      effort: effort.toLowerCase(),
      prompt,
      history: history.slice(-32).map(({ role, text }) => ({
        role: ['user', 'learner'].includes(role) ? 'user' : 'assistant',
        text,
      })),
    });
  };
})();

(() => {
  'use strict';
  const escape = (value) => String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
  let activeThread, persist;
  function html(thread, message, index, save) {
    activeThread = thread;
    persist = save;
    return (Array.isArray(message.proposals) ? message.proposals : []).map((proposal, number) => {
      if (!['note', 'cards'].includes(proposal?.kind)) return '';
      const payload = proposal.payload || {};
      const preview = proposal.kind === 'note' ? `${payload.title || 'Note'}\n${payload.body || ''}` : (payload.cards || []).map((card) => card.q).join('\n');
      const full = proposal.kind === 'note' ? window.redeMarkdown.render(payload.body || '') : (payload.cards || []).map(card => `<section><p><strong>Question:</strong> ${escape(card.q)}</p><p><strong>Answer:</strong> ${escape(card.a)}</p>${card.why ? `<p><strong>Why:</strong> ${escape(card.why)}</p>` : ''}${card.hint ? `<p><strong>Hint:</strong> ${escape(card.hint)}</p>` : ''}</section>`).join('');
      const status = proposal.status;
      return `<div class="rede-proposal"><strong>${proposal.kind === 'note' ? 'Suggested note' : 'Suggested cards'}</strong><p>${escape(preview.slice(0, 300))}</p><details><summary>Read full suggestion</summary>${full}</details>${status ? `<span>${status === 'added' ? 'Added' : 'Dismissed'}</span>` : `<button type="button" class="primary" data-proposal="${index}:${number}:add">${proposal.kind === 'note' ? 'Add to notes' : 'Add cards'}</button> <button type="button" data-proposal="${index}:${number}:dismiss">Dismiss</button><p role="alert"></p>`}</div>`;
    }).join('');
  }
  document.addEventListener('click', async (event) => {
    const button = event.target.closest('[data-proposal]');
    if (!button || !activeThread) return;
    const [messageIndex, proposalIndex, action] = button.dataset.proposal.split(':');
    const proposal = activeThread.messages[Number(messageIndex)]?.proposals?.[Number(proposalIndex)];
    if (!proposal || proposal.status) return;
    proposal.status = action === 'add' ? 'added' : 'dismissed';
    const card = button.closest('.rede-proposal');
    card.querySelectorAll('button').forEach((item) => { item.disabled = true; });
    const buttons = [...card.querySelectorAll('button')];
    try {
      if (action === 'add') {
        if (proposal.kind === 'note') {
          window.redeAddMaterial({ ...activeThread, title: proposal.payload.title }, 'Notes', proposal.payload.body);
        } else {
          const result = window.redeAddMaterial(activeThread, 'Cards', JSON.stringify(proposal.payload.cards));
          window.redeCardNotice = window.redeNotes.addedText(result);
        }
      }
    } catch (error) {
      // Nothing was added, so the student can choose again.
      delete proposal.status;
      buttons.forEach((item) => { item.disabled = false; });
      card.querySelector('[role=alert]').textContent = 'I could not add this. Try again.';
      return;
    }
    persist();
    buttons.forEach((item) => item.remove());
    card.insertAdjacentHTML('beforeend', `<span role="status">${proposal.status === 'added' ? 'Added' : 'Dismissed'}</span>`);
    // A failed save shows its own message with a Retry save button.
    await window.redeStorage.flush().catch(() => {});
  });
  window.redeProposals = { html };
})();

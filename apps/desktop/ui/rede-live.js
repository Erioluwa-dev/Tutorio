(() => {
  'use strict';
  const limit = 512 * 1024;
  const encoder = new TextEncoder();
  const buffers = new Map();
  const labels = {
    search_course_sources: 'Searching your course sources…',
    list_notes: 'Reading your notes…',
    read_notes: 'Reading your notes…',
    propose_note: 'Suggesting a note…',
    propose_cards: 'Suggesting flashcards…',
  };

  function apply(buffer, event) {
    if (buffer.ended || !event || !Number.isInteger(event.attempt) || !Number.isInteger(event.seq) || event.seq < 0) return buffer;
    if (buffer.attempt != null && event.attempt < buffer.attempt) return buffer;
    if (buffer.attempt == null || event.attempt > buffer.attempt) {
      buffer.attempt = event.attempt;
      buffer.seq = event.seq === 0 ? -1 : 0;
      buffer.text = '';
      buffer.bytes = 0;
      buffer.invalid = false;
    }
    if (event.seq <= buffer.seq) return buffer;
    if (event.seq !== buffer.seq + 1) {
      buffer.invalid = true;
      buffer.text = '';
      buffer.bytes = 0;
    }
    buffer.seq = event.seq;
    if (event.kind === 'reset') {
      buffer.text = '';
      buffer.bytes = 0;
    } else if (event.kind === 'delta' && !buffer.invalid && typeof event.text === 'string') {
      buffer.bytes += encoder.encode(event.text).length;
      if (buffer.bytes > limit) {
        buffer.invalid = true;
        buffer.text = '';
        buffer.bytes = 0;
      } else buffer.text += event.text;
    }
    return buffer;
  }

  function follow(feed) {
    return feed.scrollHeight - feed.scrollTop - feed.clientHeight <= 48;
  }
  function paint(buffer) {
    buffer.frame = 0;
    if (buffer.ended || !buffer.node?.isConnected) return;
    const feed = document.getElementById('feed');
    const stick = follow(feed);
    buffer.node.nodeValue = buffer.cited ? '' : buffer.text || '';
    buffer.preview.hidden = !buffer.node.nodeValue;
    if (stick) feed.scrollTop = feed.scrollHeight;
  }
  function schedule(buffer) {
    if (!buffer.frame) buffer.frame = requestAnimationFrame(() => paint(buffer));
  }
  function status(buffer, event) {
    if (event.kind === 'status') {
      const phase = { starting: 'starting', thinking: 'thinking', writing: 'writing', checking: 'checking' }[event.phase];
      if (phase) buffer.status = `${buffer.agent} is ${phase}…`;
    } else if (event.kind === 'tool') {
      if (event.state === 'running') {
        const name = Object.keys(labels).find((key) => event.name === key || String(event.name).endsWith('__' + key));
        buffer.status = labels[name] || 'Working…';
      } else buffer.status = `${buffer.agent} is thinking…`;
    } else if (event.kind === 'delta') buffer.status = `${buffer.agent} is writing…`;
    if (buffer.line?.isConnected && buffer.line.textContent !== buffer.status) buffer.line.textContent = buffer.status;
  }
  function receive(event) {
    const buffer = buffers.get(event?.requestId);
    if (!buffer || buffer.ended || !Number.isInteger(event.attempt) || !Number.isInteger(event.seq) || event.seq < 0) return;
    const attempt = buffer.attempt || 0;
    const seq = buffer.seq ?? -1;
    if (event.attempt < attempt || (event.attempt === attempt && event.seq <= seq)) return;
    apply(buffer, event);
    status(buffer, event);
    schedule(buffer);
  }
  function start(id, agent, cited) {
    buffers.set(id, { agent, cited, text: '', status: `${agent} is starting…` });
  }
  function attach(id, stop) {
    const buffer = buffers.get(id);
    const parent = document.getElementById('messages');
    if (!buffer || !parent) return;
    const row = document.createElement('div');
    row.id = 'job';
    row.className = 'live-job';
    const line = document.createElement('span');
    line.setAttribute('role', 'status');
    line.setAttribute('aria-live', 'polite');
    line.textContent = buffer.status;
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = 'Stop';
    button.onclick = () => { const focused = document.activeElement === button; stop(); if (focused) document.getElementById('question')?.focus(); };
    row.append(line, button);
    const preview = document.createElement('div');
    preview.className = 'answer live-answer';
    preview.setAttribute('aria-hidden', 'true');
    const node = document.createTextNode(buffer.cited ? '' : buffer.text || '');
    preview.append(node);
    preview.hidden = !node.nodeValue;
    parent.append(row, preview);
    Object.assign(buffer, { row, line, preview, node });
  }
  function end(id, remove = true) {
    const buffer = buffers.get(id);
    if (!buffer) return;
    buffer.ended = true;
    if (buffer.frame) cancelAnimationFrame(buffer.frame);
    if (remove) {
      buffer.row?.remove();
      buffer.preview?.remove();
    }
    buffers.delete(id);
  }
  window.redeLive = { apply, receive, start, attach, end };
})();

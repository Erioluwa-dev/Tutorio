(() => {
  'use strict';
  const N = window.redeNotes;
  const esc = value => String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
  const names = {calculation:'Calculations', language:'Language or essays', other:'Other'};
  let session = null;
  const data = t => window.redeStudyRead(t);
  const write = (t, value) => window.redeStudyWrite(t, value);
  function close() {
    if (!session) return;
    const old = session;
    const area = old.dialog.querySelector('[name=body]');
    if (area && area.value !== old.body) { old.body = area.value; persist(); }
    void window.redeStorage.flush().catch(() => {});
    session = null;
    if (old.job) window.redeNoteCancel(old.job);
    old.dialog.remove();
    window.dispatchEvent(new CustomEvent('rede-note-draft-changed', {detail:{id:old.thread.id}}));
    if (old.opener?.isConnected) old.opener.focus();
    else document.getElementById('question')?.focus();
  }
  function start(thread, args, mode, index) {
    if (session) close();
    const study = data(thread);
    if (study.draft) { window.dispatchEvent(new CustomEvent('rede-finish-draft')); return; }
    const ctx = window.redeNoteContext();
    const stored = ctx.preferences.noteStyles;
    const hasStyle = !!(stored && (stored.courses?.[thread.course] || stored.default));
    const original = mode === 'rewrite' ? structuredClone(study.notes[index]) : null;
    const source = original?.body ?? args?.source ?? study.notes[study.active]?.body ?? '';
    const title = original?.title ?? args?.title ?? study.notes[study.active]?.title ?? thread.title;
    const style = N.resolveStyle(ctx.preferences, thread.course);
    const course = ctx.courses?.find(c => c.id === thread.course);
    const kind = style.kind === 'auto' ? N.detectKind(title, course?.title) : style.kind;
    const dialog = document.createElement('dialog');
    dialog.className = 'rns-dialog';
    document.body.append(dialog);
    session = {thread, mode, index, source, title, reference:args?.reference, original, style, kind, sample:'', changed:false, scope: mode === 'settings' ? 'default' : 'note', token:crypto.randomUUID(), dialog, opener:document.activeElement};
    dialog.addEventListener('cancel', e => { e.preventDefault(); close(); });
    dialog.addEventListener('click', click);
    dialog.addEventListener('input', input);
    dialog.addEventListener('change', input);
    dialog.showModal();
    if (mode !== 'settings' && hasStyle) { session.saved = true; generate(); }
    else settings();
  }
  function shell(content) {
    const s = session;
    if (!s) return;
    s.dialog.innerHTML = `<div class="rns-content">${content}</div>`;
    s.dialog.querySelector('button, input, select, textarea')?.focus();
  }
  function settings(error = '') {
    const s = session;
    const settingsMode = s.mode === 'settings';
    shell(`<h2>${settingsMode ? 'Note style' : 'How do you like your notes?'}</h2>
      ${error ? `<p role="alert">${esc(error)}</p>` : ''}
      <fieldset><legend>Note style</legend>
      <label><input type="radio" name="level" value="simple" ${s.style.level === 'simple' ? 'checked' : ''}> Simple <small>Use everyday words and explain each step.</small></label>
      <label><input type="radio" name="level" value="technical" ${s.style.level === 'technical' ? 'checked' : ''}> Technical <small>Use the correct terms, formulas and more detail.</small></label></fieldset>
      <label>Subject type <select name="kind">${Object.entries(names).map(([v,n]) => `<option value="${v}" ${v === s.kind ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
      <details ${s.sample ? 'open' : ''}><summary>Use my own style <small>Paste a page of notes you like and I'll copy the layout.</small></summary><p>I'll keep the layout and write about your current topic. Leave out names and personal details. Your selected agent will read this sample.</p>
      <label>Paste a sample of your notes<textarea name="sample" rows="6">${esc(s.sample)}</textarea></label><p data-count>${s.sample.length} of 4,000 characters</p><button type="button" data-action="clear">Clear sample</button></details>
      ${settingsMode ? scopes(s) : ''}
      <div class="rns-actions"><button class="primary" data-action="generate">${settingsMode ? 'Preview style' : 'Show draft'}</button>
      ${settingsMode ? '<button data-action="save-template">Save template</button>' : s.mode === 'draft' ? '<button data-action="original">Save original reply</button>' : ''}
      ${settingsMode && s.thread.course ? '<button data-action="remove-course">Remove course template</button>' : ''}${settingsMode ? '<button data-action="reset">Reset my style</button>' : ''}<button data-action="close">Cancel</button></div>`);
  }
  function persist() {
    const s = session, study = data(s.thread);
    if (study.draft && study.draft.token !== s.token) return false;
    study.draft = {type:'proposal', noteStyle:true, token:s.token, title:s.title, body:s.body, mode:s.mode, index:s.index, original:s.original, source:s.source, reference:s.reference, style:s.style, kind:s.kind, changed:s.changed, scope:s.scope};
    write(s.thread, study);
    window.dispatchEvent(new CustomEvent('rede-note-draft-changed', {detail:{id:s.thread.id}}));
    return true;
  }
  async function generate() {
    const s = session;
    if (s.sample.length > 4000) return settings('Shorten your sample to 4,000 characters.');
    const run = async prompt => {
      if (typeof prompt !== 'string') throw Error('Choose a shorter passage so I can use all of it.');
      return window.redeAsk(prompt, s.thread, undefined, {title:'Drafting a note', onJob:id => { s.job = id; }});
    };
    try {
      if (s.sample) {
        shell('<h2>Reading your sample...</h2><p role="status" aria-live="polite">Reading your sample...</p><button data-action="close">Cancel</button>');
        const parsed = N.parseTemplate(await run(N.templatePrompt(s.sample)));
        if (session !== s) return;
        if (!parsed) return settings("I couldn't read that style. Try another sample or use Simple.");
        s.style = {...s.style, ...parsed}; s.changed = true; if (s.mode === 'draft') s.scope = 'default';
      }
      shell(`<h2>Writing your note...</h2>${s.saved ? '<p>Using your saved style</p>' : ''}<p role="status" aria-live="polite">Writing your note...</p><button data-action="close">Cancel</button>`);
      const args = {title:s.title, source:s.source, style:s.style, kind:s.kind};
      const result = N.checkDraft(await run(s.mode === 'rewrite' ? N.rewritePrompt(args) : N.draftPrompt(args)));
      if (session !== s) return;
      s.job = null;
      if (!result.ok) throw Error(result.reason === 'insufficient' ? 'I need more information. Choose a longer reply.' : "I couldn't finish your draft. Your note is unchanged.");
      s.body = result.body; s.sample = '';
      if (!persist()) throw Error('Save or cancel your open draft first.');
      preview();
    } catch (error) {
      if (session !== s) return;
      s.job = null;
      const known = ['Choose a shorter passage so I can use all of it.', 'I need more information. Choose a longer reply.', 'Save or cancel your open draft first.'];
      const msg = known.includes(error.message) ? error.message : "I couldn't finish your draft. Your note is unchanged.";
      shell(`<h2>Your draft</h2><p role="alert">${esc(msg)}</p><button data-action="retry">Try again</button><button data-action="change">Change style</button><button data-action="close">Cancel</button>`);
    }
  }
  const scopes = s => `<fieldset><legend>Use this style for</legend>${[...(s.mode === 'settings' ? [] : [['note','This note only']]), ...(s.thread.course ? [['course','This course']] : []), ['default','All my notes']].map(([v,n]) => `<label><input type="radio" name="scope" value="${v}" ${s.scope === v ? 'checked' : ''}> ${n}</label>`).join('')}</fieldset>`;
  function preview(error = '') {
    const s = session;
    const broken = N.splitQuiz(s.body).some(p => p.type === 'broken');
    shell(`<h2>${s.mode === 'rewrite' ? 'Review note change' : 'Your draft'}</h2>${s.saved ? '<p>Using your saved style</p>' : ''}<p>${esc(N.describeStyle(s.style))} · ${esc(names[s.kind])}</p>
      ${error ? `<p role="alert">${esc(error)}</p>` : ''}${broken ? `<p role="alert">I couldn't load these questions.</p><button data-action="edit">Edit draft</button>` : ''}
      <div class="rns-comparison">${s.mode === 'rewrite' ? `<section><h3>Current note</h3>${window.redeProse(s.original.body)}</section>` : ''}<section>${s.mode === 'rewrite' ? '<h3>New draft</h3>' : ''}${window.redeProse(s.body)}</section></div>
      ${(s.changed && s.mode === 'draft') || s.mode === 'settings' ? scopes(s) : ''}
      <div class="rns-actions">${s.mode === 'settings' ? '<button class="primary" data-action="save-template">Save template</button>' : s.mode === 'rewrite' ? '<button class="primary" data-action="replace">Replace note</button><button data-action="save-new">Save as new note</button>' : `<button class="primary" data-action="save">${s.scope === 'note' ? 'Save note' : 'Save note and template'}</button>`}<button data-action="change">Change style</button><button data-action="edit">Edit draft</button><button data-action="discard">Discard</button></div>`);
  }
  function input(e) {
    const s = session, el = e.target;
    if (el.name === 'body') { s.body = el.value; persist(); }
    if (el.name === 'sample') { s.sample = el.value; s.dialog.querySelector('[data-count]').textContent = `${s.sample.length} of 4,000 characters`; }
    if (el.name === 'level') { s.style.level = el.value; s.changed = true; if (s.mode === 'draft') s.scope = 'default'; }
    if (el.name === 'kind') { s.kind = el.value; s.style.kind = el.value; s.changed = true; if (s.mode === 'draft') s.scope = 'default'; }
    if (el.name === 'scope') { s.scope = el.value; if (s.body && !s.dialog.querySelector('[name=level]')) { persist(); preview(); } }
  }
  function saveTemplate(scope) {
    const s = session, ctx = window.redeNoteContext();
    N.saveStyle(ctx.preferences, scope, s.thread.course, s.style); ctx.save();
  }
  async function click(e) {
    const action = e.target.closest('[data-action]')?.dataset.action, s = session;
    if (!action || !s) return;
    if (action === 'close') return close();
    if (action === 'clear') { s.sample = ''; return settings(); }
    if (action === 'change') return settings();
    if (action === 'generate' || action === 'retry') return generate();
    if (action === 'remove-course' || action === 'reset') { const ctx = window.redeNoteContext(); N.removeStyle(ctx.preferences, action === 'reset' ? 'default' : 'course', s.thread.course); ctx.save(); return close(); }
    if (action === 'save-template') {
      if (s.sample) {
        if (s.sample.length > 4000) return settings('Shorten your sample to 4,000 characters.');
        try {
          shell('<p role="status">Reading your sample...</p><button data-action="close">Cancel</button>');
          const parsed = N.parseTemplate(await window.redeAsk(N.templatePrompt(s.sample), s.thread, undefined, {title:'Drafting a note', onJob:id => { s.job = id; }}));
          if (session !== s) return;
          s.job = null;
          if (!parsed) return settings("I couldn't read that style. Try another sample or use Simple.");
          s.style = {...s.style, ...parsed}; s.sample = '';
        } catch { if (session === s) settings("I couldn't finish your draft. Your note is unchanged."); return; }
      }
      saveTemplate(s.scope);
      const d = data(s.thread); if (d.draft?.noteStyle) { delete d.draft; write(s.thread, d); }
      close(); return window.redeShowNotes(s.thread);
    }
    if (action === 'edit') { s.beforeEdit = s.body; return shell(`<h2>Edit draft</h2><label>Note body<textarea name="body" rows="16">${esc(s.body)}</textarea></label><div class="rns-actions"><button data-action="preview-edit">Preview</button><button data-action="cancel-edit">Cancel</button></div>`); }
    if (action === 'cancel-edit') { s.body = s.beforeEdit; persist(); return preview(); }
    if (action === 'preview-edit') { s.body = s.dialog.querySelector('[name=body]').value; persist(); return preview(); }
    if (action === 'preview') return preview();
    if (action === 'discard') { const d = data(s.thread); if (d.draft?.noteStyle) { delete d.draft; write(s.thread, d); } close(); return window.redeShowNotes(s.thread); }
    if (action === 'original' && s.mode !== 'draft') return;
    if (action === 'original' || action === 'save' || action === 'save-new' || action === 'replace') {
      const d = data(s.thread);
      if (action === 'replace' && !N.canReplace(d.notes[s.index], s.original)) return preview('This note changed while you were working.');
      if (d.draft && d.draft.token !== s.token) return preview('Save or cancel your open draft first.');
      if (action === 'replace') {
        const note = d.notes[s.index];
        d.active = s.index;
        window.redeUpdateStoredNote(s.thread, d, note.title, s.body, note.references || []);
        delete d.draft; write(s.thread, d);
      } else {
        if (d.draft?.noteStyle) { delete d.draft; write(s.thread, d); }
        window.redeAddMaterial(s.thread, 'Notes', action === 'original' ? s.source : s.body, s.reference);
      }
      if (action === 'save' && s.scope !== 'note') saveTemplate(s.scope);
      const body = action === 'original' ? s.source : s.body;
      close(); window.redeShowNotes(s.thread); void window.redeMedia?.resolve(body, s.thread);
    }
  }
  function resume(thread) {
    if (session) return;
    const draft = data(thread).draft;
    if (!draft?.noteStyle) return;
    const dialog = document.createElement('dialog'); dialog.className = 'rns-dialog'; document.body.append(dialog);
    session = {...draft, thread, dialog, opener:document.activeElement, sample:'', source:draft.source || draft.original?.body || '', saved:false};
    dialog.addEventListener('cancel', e => { e.preventDefault(); close(); }); dialog.addEventListener('click', click); dialog.addEventListener('input', input); dialog.addEventListener('change', input); dialog.showModal(); preview();
  }
  window.redeNoteStyle = {draft:(thread, args) => start(thread, args, 'draft'), open:thread => start(thread, {}, 'settings'), rewrite:(thread, index) => start(thread, {}, 'rewrite', index), resume, close};
})();

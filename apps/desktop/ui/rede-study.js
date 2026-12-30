(() => {
  'use strict';
  const esc = (value) =>
    String(value)
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;');
  const icon = (path) =>
    `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${path}"/></svg>`;
  const button = (action, label, title = '', css = '') =>
    `<button type="button" class="${css}" data-study="${action}" ${title ? `title="${title}" aria-label="${title}"` : ''}>${label}</button>`;
  const primary = (action, label) => button(action, label, '', 'fs-primary');
  const demoText = `A **binary search tree** (BST) stores values in order. At every node, smaller values go to the left and larger values go to the right.

[tree]

## How search works

Start at the root and compare the target with the current value. Each comparison rules out an entire subtree.

> To find 6, go left from 8 to 3, then right from 3 to 6.

## Time complexity

Search takes **O(h)** steps for a tree of height h. A balanced tree keeps the height near log₂ n. A chain of n nodes can take **O(n)** steps.

## In-order traversal

Visit the left subtree, then the node, then the right subtree. For the tree above, the sorted sequence is **1, 3, 6, 8, 10, 14**.`;
  const demoCards = [
    ['Where do values smaller than a node belong in a binary search tree?', 'In its left subtree'],
    ['Which traversal reads a binary search tree in ascending order?', 'In-order traversal'],
    ['What is the worst-case search cost in a balanced BST?', 'O(log n)'],
    ['What is the worst-case search cost in a chain of n nodes?', 'O(n)'],
    ['Where does a value larger than the current node belong?', 'In its right subtree'],
    ['Which nodes do you visit to find 6 in the example tree?', '8 → 3 → 6'],
  ];
  const key = (thread) => 'rede.study.v1.' + thread.id;
  const pending = new Map();
  const sideDrafts = new Map();
  let mounted;
  let mediaChanged, draftChanged;
  window.addEventListener('rede-media-changed', event => mediaChanged?.(event.detail));
  window.addEventListener('rede-note-draft-changed', event => draftChanged?.(event.detail.id));
  const draftSnapshot = draft => JSON.stringify(draft ?? null);
  window.redeGuardStudyDraft = (state, latest, loaded) => {
    if (latest?.draft && draftSnapshot(latest.draft) !== loaded) state.draft = latest.draft;
  };
  const inlineAnswers = new Map();
  let navigation = null;
  const read = (thread) => {
    const saved = window.redeStorage.getStudy(thread.id);
    if (saved) return saved;
    const example = thread.id === 'trees';
    return {
      notes: [
        { title: example ? 'Binary search trees' : thread.title, body: example ? demoText : '', versions: [] },
      ],
      active: 0,
      cards: example ? demoCards : [],
      pos: 0,
      learned: [],
      chats: {},
    };
  };
  function updateStoredNote(thread, state, title, text, references = []) {
    const n = state.notes[state.active];
    if (n.body === text && n.title === title && (n.authored || n.body) && JSON.stringify(n.references || []) === JSON.stringify(references)) return;
    if (n.body || n.authored) {
      n.versions.unshift({ title:n.title, body:n.body, date:Date.now(), references:n.references || [] });
      n.versions.length = Math.min(n.versions.length, 20);
    }
    n.title = title; n.body = text; n.authored = true; n.references = references;
    if (thread.document && state.active === 0) window.dispatchEvent(new CustomEvent('rede-note-title', {detail:{id:thread.id, title}}));
  }
  window.redeUpdateStoredNote = updateStoredNote;
  window.redeStudyRead = read;
  window.redeStudyWrite = (thread, data) => window.redeStorage.setStudy(thread.id, data);
  window.redeNotebook = (thread) => {
    const { notes, draft, active } = read(thread);
    const entries = notes
      .map((n, index) => ({ ...n, index }))
      .filter((n) => n.body || n.authored || (thread.document && n.index === 0));
    if (draft) {
      if (!draft.create && !['topic', 'proposal'].includes(draft.type)) {
        const original = entries.findIndex((n) => n.index === active);
        if (original >= 0) entries.splice(original, 1);
      }
      entries.unshift({ ...draft, index: active, title: draft.title + ' · Draft' });
    }
    return entries;
  };
  window.redeSelectNote = (thread, index) => {
    const data = read(thread);
    if (data.active === index) return true;
    if (data.draft || !data.notes[index]) return false;
    data.active = index;
    window.redeStorage.setStudy(thread.id, data);
    return true;
  };
  window.redeHas = (thread, kind) => {
    const data = read(thread);
    if (kind === 'Notes') return data.notes.some((n) => n.body.trim() || n.authored);
    if (kind === 'Cards') return data.cards.length > 0;
    return (kind === 'Quiz' || kind === 'Exam') && !!data[kind];
  };
  // Merge against the latest edit even if the learner changed tabs during generation.
  window.redeAddMaterial = (thread, kind, value, reference) => {
    const data = read(thread);
    if (kind === 'Notes') {
      const item = { title: thread.title, body: value, versions: [], references: reference ? [reference] : [] };
      if (
        !data.draft &&
        data.notes.length === 1 &&
        !data.notes[0].authored &&
        !data.notes[0].body &&
        !data.notes[0].versions.length
      )
        data.notes[0] = item;
      else {
        data.notes.push(item);
        if (!data.draft) data.active = data.notes.length - 1;
      }
    } else {
      const cards = window.redeNotes.parseCards(value);
      if (reference?.noteId) cards.forEach((card) => { card.noteId = reference.noteId; });
      const merged = window.redeNotes.mergeCards(data.cards, data.cardDetails, cards);
      data.cards = merged.cards;
      data.cardDetails = merged.details;
      window.redeStorage.setStudy(thread.id, data);
      mounted?.(key(thread), null);
      return {added: merged.added, skipped: merged.skipped};
    }
    window.redeStorage.setStudy(thread.id, data);
    mounted?.(key(thread), null);
    if (kind === 'Notes') void window.redeMedia?.resolve(value, thread);
  };
  const diagram = (target = 6) => {
    const nodes = [
      [8, 150, 26],
      [3, 83, 83],
      [10, 217, 83],
      [1, 43, 140],
      [6, 123, 140],
      [14, 257, 140],
    ];
    const parents = { 1: 3, 6: 3, 3: 8, 10: 8, 14: 10 };
    const route = [target];
    while (parents[route[0]]) route.unshift(parents[route[0]]);
    const path = route
      .map((value) =>
        nodes
          .find((n) => n[0] === value)
          .slice(1)
          .join(' '),
      )
      .join(' ');
    return `<figure>
      <svg viewBox="0 0 300 168" role="group" aria-label="Choose a node to trace its search path. Root 8 has children 3 and 10. 3 has children 1 and 6. 10 has right child 14.">
        <path d="M43 140 83 83 150 26 217 83 257 140 M83 83 123 140" stroke="var(--muted)" stroke-opacity="1" stroke-width="1.6" fill="none"/>
        <path d="M${path}" stroke="var(--accent)" stroke-width="2.5" fill="none"/>
        ${nodes
          .map(([value, x, y]) => {
            const active = route.includes(value);
            return `<g role="button" aria-label="Find ${value}" aria-pressed="${target === value}" tabindex="0" data-study="trace-${value}">
          <circle cx="${x}" cy="${y}" r="18" stroke="${active ? 'var(--accent)' : 'var(--muted)'}" fill="${value === target ? 'var(--accent)' : active ? 'var(--soft)' : 'var(--paper)'}" stroke-width="${active ? 1.8 : 1}"/>
          <text x="${x}" y="${y + 5}" text-anchor="middle" fill="${value === target ? 'var(--on-accent)' : 'var(--ink)'}" font-size="15" font-weight="600">${value}</text></g>`;
          })
          .join('')}
      </svg>
      <figcaption aria-live="polite"><span>Fig. 1</span> Search path · ${route.join(' → ')}</figcaption>
    </figure>`;
  };
  const formatted = (text) => window.redeMarkdown.render(text, { inline: true });
  // Headings are the source of truth for both the outline and exported Markdown.
  // Keep the ranges so editing one section preserves the others verbatim.
  function splitTopics(body) {
    const topics = [];
    let fence = '';
    for (const match of body.matchAll(/^(`{3,}|~{3,}|#{1,4}[ \t]+)(.*)$/gm)) {
      const [, marker, title] = match;
      if (marker[0] !== '#') {
        if (!fence) fence = marker;
        else if (marker.startsWith(fence) && !title.trim()) fence = '';
      } else if (!fence && title.trim()) {
        if (topics.length) topics.at(-1).end = match.index;
        topics.push({
          title: title.trim(),
          marker,
          start: match.index,
          content: match.index + match[0].length,
          end: body.length,
        });
      }
    }
    return topics;
  }
  function prose(body, example) {
    const source = String(body ?? '');
    let marker = 'REDE_TREE_DIAGRAM_MARKER_7f2a';
    while (source.includes(marker)) marker += '_';
    const rendered = window.redeMarkdown.render(
      source.split('\n').map((line) => line === '[tree]' && example ? marker : line).join('\n'),
    );
    return rendered.replace(`<p>${marker}</p>`, diagram());
  }
  window.redeProse = (text) => window.redeMarkdown.render(text);
  const shuffle = (values) => {
    const result = values.slice();
    for (let i = result.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [result[i], result[j]] = [result[j], result[i]];
    }
    return result;
  };
  // Each test snapshots its questions so adding cards mid-session cannot change the score.
  function testFrom(cards, details, timed) {
    const entries = cards.map((_, i) => window.redeNotes.readCard(cards, details, i));
    const answers = [...new Set(entries.map((c) => c.a))];
    return {
      questions: shuffle(entries).map(({q, a, why, section, noteId}) => ({
        q,
        a, why, section, noteId,
        options: shuffle([a, ...shuffle(answers.filter((x) => x !== a)).slice(0, 3)]),
      })),
      responses: {},
      index: 0,
      until: timed ? Date.now() + cards.length * 30000 : null,
      done: false,
    };
  }
  let timer;
  window.renderStudy = (el, kind, thread) => {
    clearInterval(timer);
    el.innerHTML = '<div class="fs-root"><div class="fs-scroll"></div><div class="fs-chat"></div></div>';
    const root = el.firstElementChild;
    const find = (selector) => root.querySelector(selector);
    const body = find('.fs-scroll');
    const chat = find('.fs-chat');
    let state = read(thread);
    let loadedDraft = draftSnapshot(state.draft), suppressResume = false;
    const note = () => state.notes[state.active];
    const timed = kind === 'Exam';
    const draftView = () => (kind === 'Notes' && state.draft ? state.draft.type || 'edit' : '');
    const addReferences = (reference) => {
      const all = [...(note().references || []), reference].filter(Boolean).map((r) => JSON.stringify(r));
      return [...new Set(all)].map((r) => JSON.parse(r));
    };
    // Replies saved before dates were recorded stay undated.
    const sourceOf = (reply, role) => ({
      role,
      agent: reply.agent || thread.agent || '',
      threadId: thread.id,
      ...(reply.date && { date: reply.date }),
    });
    let view = draftView(),
      quote = '',
      flipped = false, hintShown = false, notice = kind === 'Cards' ? (window.redeCardNotice || '') : '';
    if (kind === 'Cards') window.redeCardNotice = '';
    const blockDraft = () => {
      if (!state.draft) return false;
      window.dispatchEvent(new CustomEvent('rede-finish-draft'));
      return true;
    };
    const save = () => {
      try {
        const latest = window.redeStorage.getStudy(thread.id);
        state.media = latest?.media || state.media;
        window.redeGuardStudyDraft(state, latest, loadedDraft);
        window.redeStorage.setStudy(thread.id, state);
        loadedDraft = draftSnapshot(state.draft);
      } catch {
        alert('Storage is full. Copy your work before leaving this panel.');
      }
    };
    function updateNote(title, text, references = note().references || []) {
      updateStoredNote(thread, state, title, text, references);
      save();
    }
    function notes() {
      const n = state.draft || note();
      if (view === 'topic')
        return `<form class="fs-form" data-form="topic">
        <div class="fs-row"><b>${n.index == null ? 'New subtopic' : 'Edit subtopic'}</b><i></i>${button('back', 'Cancel')}<button class="fs-primary">Save</button></div>
        <small>In ${esc(note().title)}${n.optional ? ' · Saving adds an optional section. Exam topics stay the same.' : ''}</small>
        <input aria-label="Subtopic title" required pattern=".*\\S.*" value="${esc(n.title)}" placeholder="Subtopic title">
        <textarea aria-label="Subtopic body" placeholder="Add an explanation, example or question…" rows="12">${esc(n.body)}</textarea>
        <small>Draft saved locally · **Bold** · &gt; Callout</small><p class="fs-draft-error" role="alert"></p></form>`;
      if (view === 'edit')
        return `<form class="fs-form" data-form="edit">
        <div class="fs-row"><b>${n.create || !note().body ? 'New note' : 'Edit note'}</b><i></i>${button('back', 'Cancel')}<button class="fs-primary">Save</button></div>
        <input aria-label="Note title" required maxlength="160" value="${esc(n.title)}" placeholder="Note title">
        <textarea aria-label="Note body" placeholder="Write your note…" rows="16">${esc(n.body)}</textarea>
        <div class="rede-media-editor"><label>Words for picture or video <input aria-label="Words for picture or video" maxlength="80"></label> ${button("mediaPicture", "Picture")} ${button("mediaVideo", "Video")}</div>
        <small>Use ## for a subtopic or save and choose + Subtopic.</small></form>`;
      if (view === 'proposal' && n.noteStyle) { if (!suppressResume) queueMicrotask(() => window.redeNoteStyle.resume(thread)); return `<p>Your draft is saved. It isn't in your notes yet.</p>${primary('openDraft', 'Open draft')} ${button('discard', 'Discard')}`; }
      if (view === 'proposal')
        return `<div class="fs-form"><div class="fs-row"><b>Review note change</b><i></i>${button('discard', 'Discard')} ${button('revise', 'Edit')} ${primary('accept', 'Save')}</div>
        <small>${n.mode === 'append' ? 'Text to add' : 'Current text and replacement'}</small>
        ${n.mode === 'append' ? `<pre class="fs-text">${esc(n.added)}</pre>` : `<div class="fs-row"><pre class="fs-text">${esc(n.baseBody)}</pre><pre class="fs-text">${esc(n.body)}</pre></div>`}<small>Draft saved locally</small></div>`;
      if (view === 'versions')
        return `<div class="fs-row"><b>Version history</b><i></i>${button('back', 'Done')}</div>
        ${
          n.versions
            .map(
              (v, i) => `<details><summary>${esc(v.title)} · ${new Date(v.date).toLocaleString()}</summary>
        <p class="fs-text">${esc(v.body)}</p>${primary('restore-' + i, 'Restore version')}</details>`,
            )
            .join('') || '<p>Your last 20 saved revisions will appear here.</p>'
        }`;
      const topics = splitTopics(n.body);
      const outline = topics
        .map(
          (part, i) =>
            `<button type="button" data-study="jump-${i}"><span>${String(i + 1).padStart(2, '0')}</span>${esc(part.title)}</button>`,
        )
        .join('');
      const intro = n.body.slice(0, topics[0]?.start);
      let quizNumber = 0;
      const noteBody = (text) => window.redeNotes.splitQuiz(text).map((part) => {
        if (part.type === 'text') {
          const markers = window.redeNotes.findMedia(part.text); let at = 0, out = '';
          for (const marker of markers) { out += prose(part.text.slice(at, marker.start), thread.id === 'trees') + window.redeMedia.html(marker, state); at = marker.end; }
          return out + prose(part.text.slice(at), thread.id === 'trees');
        }
        if (part.type === 'broken') return `<div class="fs-inline-quiz" role="alert"><p>I couldn't load these questions.</p>${button('edit', 'Edit note')}</div>`;
        return part.questions.map((q) => {
          const id = quizNumber++;
          const key = `${thread.id}:${state.active}:${n.body}:${id}`;
          const answer = inlineAnswers.get(key) || {};
          return `<div class="fs-inline-quiz" data-quiz="${id}" tabindex="-1"><fieldset><legend>${esc(q.q)}</legend>
            ${q.options.map((option, i) => `<label><input type="radio" name="quiz-${id}" value="${i}" ${answer.selected === i ? 'checked' : ''} ${answer.checked ? 'disabled' : ''}> ${esc(option)}</label>`).join('')}</fieldset>
            ${answer.checked ? `<div role="status"><p>${q.options[answer.selected] === q.a ? 'Correct.' : 'The correct answer is ' + esc(q.a) + '.'}</p><p>${esc(q.why)}</p>${button('inlineRead-' + id, 'Read ' + esc(q.section))}</div>${button('inlineRetry-' + id, 'Try again')}` : button('inlineCheck-' + id, 'Check answer')}
          </div>`;
        }).join('');
      }).join('');
      const quizQuestions = window.redeNotes.splitQuiz(n.body).flatMap((part) => part.type === 'quiz' ? part.questions : []);
      currentQuiz = quizQuestions;
      const introHtml = noteBody(intro);
      const sections = topics
        .map(
          (part, i) => `<section class="fs-topic" data-part="${i}" tabindex="-1">
        <div class="fs-row"><h3>${formatted(part.title)}</h3><i></i>
        ${button('ask-' + i, icon('M20 3H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h3v3l5-3h8a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2Z'), 'Ask about this subtopic')}
        ${button('topic-' + i, icon('m15 5 4 4M4 20l5-1L21 7l-4-4L5 15z'), 'Edit subtopic')}</div>
        ${noteBody(n.body.slice(part.content, part.end))}
        ${button('deeper-' + i, icon('M4 5h16M4 11h10M4 17h5M18 12v9m-4-4 4 4 4-4') + ' Go deeper', '', 'fs-deeper')}
        </section>`,
        )
        .join('');
      const refs = [
        ...new Set(
          (n.references || []).map((r) =>
            [r.role, r.agent, r.date && new Date(r.date).toLocaleDateString()].filter(Boolean).join(', '),
          ),
        ),
      ].join(' · ');
      return `<div class="fs-row fs-tools">
        <select aria-label="Choose note">${state.notes.map((item, i) => `<option value="${i}" ${i === state.active ? 'selected' : ''}>${state.notes.length === 1 ? 'Study notes' : esc(item.title)}</option>`).join('')}</select>
        ${button('new', icon('M12 5v14M5 12h14') + ' New note', 'New note')}
        ${button('style', 'Note style')}
        <i></i>
        ${button('duplicate', icon('M9 9h11v11H9zM5 15H3V3h12v2'), 'Duplicate note')}
        ${button('versions', icon('M3 4v6h6M3 10a9 9 0 1 1 2 8M12 7v5l3 2'), 'Version history')}
        ${button('download', icon('M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4'), 'Export Markdown')}
        ${button('generate', 'Generate flashcards')}
        ${button('edit', icon('m15 5 4 4M4 20l5-1L21 7l-4-4L5 15z') + ' Edit')}
        ${n.body ? button('rewrite', 'Rewrite note') : ''}
      </div><p role="status">${esc(notice)}</p>${navigation?.back && navigation.threadId === thread.id ? button('returnQuestion', 'Back to question') : ''}${refs ? `<small class="fs-references">Includes text from ${esc(refs)}</small>` : ''}
      <article><h2>${esc(n.title)}</h2>
      <div class="fs-row fs-topic-tools">
        ${topics.length ? `<button data-study="contents" aria-expanded="false">${icon('M8 5h14M8 12h14M8 19h14M2 5h1M2 12h1M2 19h1')} Contents · ${topics.length}</button>` : ''}
        ${button('topic', icon('M12 5v14M5 12h14') + ' Subtopic', 'Add subtopic')}
      </div>
      <nav class="fs-outline" aria-label="Note contents" hidden>${outline}</nav>
      ${n.body ? introHtml + sections : `<p>Write a note or save a tutor reply.</p>${primary('edit', 'Write a note')} ${thread.messages?.some((m) => m.role === 'assistant' && !m.error) ? button('copy', 'Use last reply') : ''}`}
      </article>`;
    }
    let currentQuiz = [];
    function explanation(item, action) {
      return `${item.why ? `<p>${esc(item.why)}</p>` : ''}${item.section && item.noteId ? button(action, 'Read ' + esc(item.section)) : ''}`;
    }
    function practice() {
      const cards = state.cards;
      if (view === 'add')
        return `<form class="fs-form" data-form="card"><b>New flashcard</b>
        <textarea required rows="4" placeholder="Question" aria-label="Question"></textarea>
        <textarea required rows="4" placeholder="Answer" aria-label="Answer">${esc(quote)}</textarea>
        <textarea rows="3" maxlength="500" aria-label="Why is this right?" placeholder="Why is this right?"></textarea>
        <textarea rows="2" maxlength="180" aria-label="Hint" placeholder="Hint"></textarea>
        <div class="fs-row">${button('back', 'Cancel')}<button class="fs-primary">Save card</button></div></form>`;
      if (kind === 'Cards') {
        const pair = cards[state.pos];
        const card = pair && window.redeNotes.readCard(cards, state.cardDetails, state.pos);
        const done = cards.length && state.learned.length === cards.length;
        return `<div class="fs-row"><b>Flashcards</b><i></i>${button('add', '+ New card')}</div>
          <h2>${esc(thread.title)}</h2><p role="status">${esc(notice)}</p>
          ${
            !card
              ? '<p>Add a question and answer to start your deck.</p>'
              : done
                ? `<p>All ${cards.length} cards learned.</p>${primary('restart', 'Review again')}`
                : `<small>Card ${state.pos + 1} of ${cards.length} · ${state.learned.length} learned</small>
          <button type="button" data-study="flip" class="fs-card">
            <small>${flipped ? 'Answer' : 'Question'}</small><strong>${esc(flipped ? card.a : card.q)}</strong>
            <small>${flipped ? 'Show question' : 'Reveal answer'}</small></button>
          ${!flipped && card.hint ? (hintShown ? `<p>${esc(card.hint)}</p>` : button('hint', 'Show hint')) : ''}
          ${flipped && card.why ? `<p><strong>Why</strong> ${esc(card.why)}</p>` : ''}
          ${flipped && card.section && card.noteId ? button('cardRead', 'Read this section') : ''}
          <div class="fs-row">${button('prev', 'Previous')}${button('next', flipped ? 'Review again' : 'Next')}<i></i>${flipped ? primary('learn', 'Got it') : ''}</div>`
          }`;
      }
      const test = state[kind];
      const previous = state.practiceHistory?.[kind] || [];
      const history = previous.length
        ? `<details><summary>Past practice · ${previous.length}</summary>${previous.map((row) => `<p>${esc(new Date(row.date).toLocaleDateString())} · ${esc(row.score)} of ${esc(row.total)} correct</p>`).join('')}</details>`
        : '';
      const verified =
        window.__TAURI__ && thread.course ? button('verified', 'Open graded course assessments') : '';
      if (!test) {
        const ready = new Set(cards.map((c) => c[1])).size > 1;
        const preview = timed && !window.__TAURI__ && thread.id === 'trees';
        return `<h2>${timed ? 'Mock exam' : 'Practice quiz'}</h2><p>${ready ? `${cards.length} questions from your deck. ${timed ? '30 seconds per question, shared across the exam. Side chat closes until submission.' : 'Check your answer after each question.'}` : 'Add at least two cards with different answers to practise.'}</p>
          ${ready ? primary('start', timed ? 'Start exam' : 'Start quiz') : button('add', '+ New card')}
          <p>Practice scores stay separate from course progress.</p>${verified}${history}
          ${preview ? '<a class="fs-source-preview" href="retrieval.html" target="_blank" rel="noopener">Explore how exam sources could work ↗</a>' : ''}`;
      }
      const { questions, responses, index } = test;
      if (test.done) {
        const score = questions.filter((item, i) => item.a === responses[i]).length;
        return `<div class="fs-row"><b>${kind} results</b><i></i>${button('reset', 'Try again')}</div>
          <p role="status">${esc(notice)}</p><h2>${score} of ${questions.length} correct</h2>${verified}${history}
          ${questions
            .map(
              (item, i) => `<div class="fs-result"><b>${i + 1}. ${esc(item.q)}</b>
          <p>${responses[i] === item.a ? '✓ Correct' : 'Your answer · ' + esc(responses[i] || 'Skipped')}</p>
          ${responses[i] !== item.a ? `<p>The correct answer is ${esc(item.a)}.</p>${explanation(item, 'resultRead-' + i)}` : ''}</div>`,
            )
            .join('')}`;
      }
      const item = questions[index];
      const answered = responses[index] !== undefined;
      const locked = !timed && answered;
      const last = index === questions.length - 1;
      return `<div class="fs-row"><b>${kind} · ${index + 1} / ${questions.length}</b><i></i><b class="fs-clock"></b></div>
        <p role="status">${esc(notice)}</p><h2>${esc(item.q)}</h2>
        ${item.options.map((o, i) => `<button class="fs-option" data-study="option-${i}" aria-pressed="${responses[index] === o}" ${locked ? 'disabled' : ''}>${String.fromCharCode(65 + i)}. ${esc(o)}</button>`).join('')}
        ${locked ? `<div role="status"><p>${responses[index] === item.a ? 'Correct!' : 'The correct answer is ' + esc(item.a) + '.'}</p>${responses[index] !== item.a ? explanation(item, 'testRead-' + index) : ''}</div>` : ''}
        <div class="fs-row">${index ? button('previous', 'Back') : ''}<i></i>
        ${timed || answered ? primary(last ? 'submit' : 'advance', last ? 'Submit' : answered ? 'Next' : 'Skip') : ''}</div>`;
    }
    const chatKey = () => (kind === 'Notes' ? 'note' + state.active : kind);
    const requestKey = () => key(thread) + '.' + chatKey();
    function showChat() {
      // Questions are welcome while drafting, but only the draft form may write.
      const drafting = view === 'edit' || view === 'topic';
      chat.hidden = !!((view && !drafting) || (timed && state.Exam && !state.Exam.done));
      if (chat.hidden) return;
      const log = state.chats[chatKey()] || [];
      const last = log.at(-1);
      const depth = last?.depth;
      chat.innerHTML = `${
        log.length
          ? `<div class="fs-row"><b>Side chat</b><i></i>
      ${kind === 'Notes' && last.role === 'Tutor' && !depth && !drafting ? button('append', '+ Add to note') : ''}${button('clear', 'Clear')}</div>
      <section aria-live="polite">${log.map((entry) => `<div><b>${esc(entry.role)}</b> ${esc(entry.text)}</div>`).join('')}</section>
      ${depth ? `<div class="fs-depth-actions">${depth.level > 1 ? button('simplify', 'Simplify') : ''}${depth.level < 5 ? button('deeper', 'Go deeper') : ''}${drafting ? '' : button('keep', '+ Save as subtopic')}</div>` : ''}`
          : ''
      }
      <div class="fs-selection fs-row" hidden><span></span>${kind === 'Notes' ? button('add', '+ Card') : ''}${button('dismiss', '×', 'Clear selection')}</div>
      <form data-form="ask"><input required aria-label="Ask about this" placeholder="Ask about this ${kind === 'Notes' ? 'note' : kind === 'Cards' ? 'deck' : kind.toLowerCase()}…" autocomplete="off">
      <button aria-label="Send side message">${icon('M12 20V4m-7 7 7-7 7 7')}</button></form>`;
      if (log.length) chat.querySelector('section').scrollTop = chat.querySelector('section').scrollHeight;
      const request = requestKey();
      const input = chat.querySelector('input');
      input.value = sideDrafts.get(request) || '';
      input.oninput = () => {
        if (input.value) sideDrafts.set(request, input.value);
        else sideDrafts.delete(request);
      };
      if (pending.has(request)) {
        input.placeholder = 'Waiting for a reply. Draft your next question…';
        chat.querySelector('form button').disabled = true;
      }
      quote = '';
    }
    const tick = () => {
      if (!root.isConnected) {
        clearInterval(timer);
        return;
      }
      const exam = state.Exam;
      if (!exam || exam.done) return;
      const left = Math.ceil((exam.until - Date.now()) / 1000);
      if (left <= 0) {
        exam.done = true;
        exam.finishedAt = exam.until;
        save();
        draw();
      } else find('.fs-clock').textContent = Math.floor(left / 60) + ':' + String(left % 60).padStart(2, '0');
    };
    function draw() {
      state.media = window.redeStorage.getStudy(thread.id)?.media || state.media;
      body.innerHTML = kind === 'Notes' && view !== 'add' ? notes() : practice();
      void window.redeMedia?.hydrate(body, {thread});
      body.scrollTop = 0;
      showChat();
      if (timed) tick();
    }
    function jump(index) {
      const section = find(`[data-part="${index}"]`);
      if (!section) return;
      section.focus({ preventScroll: true });
      section.scrollIntoView({ block: 'start' });
    }
    function readSection(section, back) {
      const matches = splitTopics(note().body).map((part, i) => ({part, i})).filter(x => x.part.title === section);
      if (matches.length !== 1) { notice = 'This section has changed or moved.'; draw(); return; }
      navigation = {threadId:thread.id, back};
      draw();
      jump(matches[0].i);
    }
    function readLinked(item) {
      const index = state.notes.findIndex(n => n.noteId === item?.noteId);
      if (index < 0 || !item.section) { notice = 'This section has changed or moved.'; draw(); return; }
      const matches = splitTopics(state.notes[index].body).filter(p => p.title === item.section);
      if (matches.length !== 1 || state.draft) { notice = 'This section has changed or moved.'; draw(); return; }
      state.active = index; save();
      navigation = {threadId:thread.id, section:item.section, back:{kind}};
      document.querySelector('#tabs [data-tool="Notes"]')?.click();
    }
    function useQuote(text) {
      quote = text.trim().slice(0, 3000);
      const area = find('.fs-selection');
      area.hidden = !quote;
      area.querySelector('span').textContent = quote;
    }
    function selectQuote() {
      const selection = window.getSelection();
      if (chat.hidden || !body.contains(selection?.anchorNode)) return;
      useQuote(selection.toString());
    }
    body.onmouseup = body.onkeyup = selectQuote;
    body.onkeydown = (event) => {
      if (event.target.matches('g[role=button]') && ['Enter', ' '].includes(event.key)) {
        event.preventDefault();
        event.target.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      }
    };
    body.oninput = (event) => {
      if (view !== 'edit' && view !== 'topic') return;
      if (event.target.matches('[aria-label="Words for picture or video"]')) return;
      const form = event.target.form;
      state.draft = {
        ...state.draft,
        title: form.querySelector('input').value,
        body: form.querySelector('textarea').value,
      };
      save();
    };
    body.onchange = (event) => {
      if (event.target.matches('.fs-inline-quiz input[type=radio]')) {
        const id = Number(event.target.closest('[data-quiz]').dataset.quiz);
        inlineAnswers.set(`${thread.id}:${state.active}:${note().body}:${id}`, {selected:Number(event.target.value), checked:false});
        return;
      }
      if (event.target.matches('select')) {
        if (blockDraft()) { event.target.value = String(state.active); return; }
        state.active = Number(event.target.value);
        save();
        draw();
      }
    };
    root.onclick = (event) => {
      const action = event.target.closest('[data-study]')?.dataset.study;
      if (!action) return;
      const [op, num] = action.split('-');
      const test = state[kind];
      if (timed && test && !test.done && test.until <= Date.now()) {
        tick();
        return;
      }
      switch (op) {
        case 'openDraft':
          window.redeNoteStyle.resume(thread);
          return;
        case 'style':
          if (!blockDraft()) window.redeNoteStyle.open(thread);
          return;
        case 'rewrite':
          if (!blockDraft()) window.redeNoteStyle.rewrite(thread, state.active);
          return;
        case 'mediaPicture':
        case 'mediaVideo': {
          const form = event.target.closest('form');
          const words = form.querySelector('[aria-label="Words for picture or video"]').value.trim().replace(/[\]\r\n]/g, '');
          if (!words) { form.querySelector('[aria-label="Words for picture or video"]').focus(); return; }
          const area = form.querySelector('textarea');
          const marker = `[[${op === 'mediaPicture' ? 'picture' : 'video'}: ${words}]]`;
          const start = area.selectionStart, end = area.selectionEnd;
          area.setRangeText('\n\n' + marker + '\n\n', start, end, 'end');
          area.dispatchEvent(new Event('input', {bubbles:true})); area.focus(); return;
        }
        case 'generate': {
          if (blockDraft() || !note().body) return;
          const n = note();
          if (!n.noteId) n.noteId = globalThis.crypto?.randomUUID?.() || `note-${Date.now()}-${Math.random().toString(36).slice(2)}`;
          const noteId = n.noteId;
          save();
          event.target.closest('button').disabled = true;
          notice = 'Generating flashcards...';
          draw();
          window.redeGenerateCards(thread, n.body, splitTopics(n.body).map(p => p.title), noteId).then(result => {
            if (!body.isConnected) return;
            state = read(thread);
            notice = window.redeNotes.addedText(result);
            // Someone who started editing while waiting keeps their place.
            if (!view) draw();
          }).catch(error => {
            notice = error.message || String(error);
            if (body.isConnected && !view) draw();
          });
          return;
        }
        case 'hint': hintShown = true; break;
        case 'inlineCheck': {
          const id = Number(num), box = find(`[data-quiz="${id}"]`);
          const selected = box.querySelector('input:checked');
          if (!selected) { box.querySelector('input')?.focus(); return; }
          inlineAnswers.set(`${thread.id}:${state.active}:${note().body}:${id}`, {selected:Number(selected.value), checked:true});
          draw();
          find(`[data-quiz="${id}"]`)?.focus({preventScroll:true});
          return;
        }
        case 'inlineRetry': {
          const id = Number(num);
          inlineAnswers.delete(`${thread.id}:${state.active}:${note().body}:${id}`);
          draw();
          find(`[data-quiz="${id}"] input`)?.focus({preventScroll:true});
          return;
        }
        case 'inlineRead':
          return readSection(currentQuiz[Number(num)]?.section, {kind:'Notes', quiz:Number(num)});
        case 'cardRead':
          return readLinked(window.redeNotes.readCard(state.cards, state.cardDetails, state.pos));
        case 'testRead':
        case 'resultRead':
          return readLinked(test.questions[Number(num)]);
        case 'returnQuestion': {
          const back = navigation?.back;
          navigation = null;
          if (!back) return;
          if (back.kind === 'Notes') { draw(); find(`[data-quiz="${back.quiz}"]`)?.focus(); find(`[data-quiz="${back.quiz}"]`)?.scrollIntoView({block:'start'}); }
          else document.querySelector(`#tabs [data-tool="${back.kind}"]`)?.click();
          return;
        }
        case 'contents': {
          const nav = find('.fs-outline');
          nav.hidden = !nav.hidden;
          find('[data-study=contents]').setAttribute('aria-expanded', String(!nav.hidden));
          return;
        }
        case 'jump':
          jump(num);
          return;
        case 'deeper':
        case 'simplify': {
          if (pending.has(requestKey())) return;
          const previous = state.chats[chatKey()]?.at(-1);
          const part = splitTopics(note().body)[Number(num)];
          const section = part?.title || previous.depth.section;
          const level = part ? 2 : previous.depth.level + (op === 'deeper' ? 1 : -1);
          const prompt =
            op === 'simplify'
              ? `Explain “${section}” more simply in ${note().title}.`
              : `Go deeper into “${section}” in ${note().title}.`;
          const context = part ? note().body.slice(part.start, part.end) : previous.text;
          void ask(prompt, { level, topic: note().title, section }, context);
          return;
        }
        case 'keep': {
          if (blockDraft()) return;
          const explanation = state.chats[chatKey()].at(-1);
          state.draft = {
            type: 'topic',
            index: null,
            optional: true,
            title: 'Optional · ' + explanation.depth.section,
            body: explanation.text.replace(/^#{1,4}\s+/gm, ''),
            references: addReferences(explanation.reference || sourceOf(explanation, 'Tutor')),
          };
          view = 'topic';
          break;
        }
        case 'ask': {
          const section = splitTopics(note().body)[Number(num)];
          const sections = splitTopics(note().body);
          const occurrence = sections.slice(0, Number(num)).filter((part) => part.title === section.title).length + 1;
          const total = sections.filter((part) => part.title === section.title).length;
          chat.querySelector('input').placeholder = `Ask about “${section.title}”${total > 1 ? ` · ${occurrence} of ${total}` : ''}`;
          useQuote(note().body.slice(section.start, section.end));
          chat.querySelector('input').focus();
          return;
        }
        case 'topic': {
          if (blockDraft()) return;
          const section = splitTopics(note().body)[Number(num)];
          state.draft = {
            type: 'topic',
            index: section ? Number(num) : null,
            title: section?.title || '',
            body: section ? note().body.slice(section.content, section.end).trim() : '',
            originalSection: section ? note().body.slice(section.start, section.end) : null,
          };
          view = 'topic';
          break;
        }
        case 'trace': {
          const figure = event.target.closest('figure');
          const keyboard = !event.detail;
          figure.outerHTML = diagram(Number(num));
          if (keyboard) find(`[data-study="${action}"]`).focus();
          return;
        }
        case 'duplicate':
          if (blockDraft()) return;
          state.notes.push({ title: note().title + ' (copy)', body: note().body, authored: true, references: note().references || [], versions: [] });
          state.active = state.notes.length - 1;
          break;
        case 'new':
          if (blockDraft()) return;
          // Reuse a new thread’s untouched placeholder, including its note title event.
          state.draft = {
            title: 'Untitled note',
            body: '',
            create: !!(note().body || note().authored || note().versions.length),
          };
          view = 'edit';
          break;
        case 'dismiss':
          quote = '';
          find('.fs-selection').hidden = true;
          return;
        case 'append': {
          if (blockDraft()) return;
          const source = state.chats[chatKey()].at(-1);
          const reference = source.reference || sourceOf(source, 'Tutor');
          state.draft = { type: 'proposal', mode: 'append', title: note().title, baseBody: note().body, added: source.text,
            body: [note().body, source.text].filter(Boolean).join('\n\n'), references: addReferences(reference) };
          view = 'proposal';
          break;
        }
        case 'copy': {
          if (blockDraft()) return;
          const source = thread.messages.filter((m) => m.role === 'assistant' && !m.error).at(-1);
          document.querySelector(`[data-note="${thread.messages.indexOf(source)}"]`)?.click();
          return;
        }
        case 'download': {
          const link = document.createElement('a');
          const text =
            '# ' + note().title + '\n\n' + note().body.replace('[tree]', '8 → (3 → (1, 6), 10 → (∅, 14))');
          link.href = URL.createObjectURL(new Blob([text], { type: 'text/markdown' }));
          link.download = note().title + '.md';
          link.click();
          setTimeout(() => URL.revokeObjectURL(link.href), 1000);
          return;
        }
        case 'edit':
        case 'add':
        case 'versions':
          if (op === 'versions' && blockDraft()) return;
          view = (op === 'edit' && draftView()) || op;
          break;
        case 'restore': {
          if (blockDraft()) return;
          const v = note().versions[Number(num)];
          updateNote(v.title, v.body, v.references || []);
          view = '';
          break;
        }
        case 'back':
          // Cancelling edits to a suggestion returns to the suggestion. Only Discard drops it.
          if (state.draft?.proposal && view === 'edit') state.draft = state.draft.proposal;
          else if (view === 'edit' || view === 'topic') delete state.draft;
          view = draftView();
          break;
        case 'accept': {
          const proposal = state.draft;
          delete state.draft;
          updateNote(proposal.title, proposal.body, proposal.references);
          view = '';
          break;
        }
        case 'revise':
          state.draft = { type: 'edit', title: state.draft.title, body: state.draft.body, references: state.draft.references, proposal: state.draft };
          view = 'edit';
          break;
        case 'discard':
          delete state.draft;
          view = '';
          break;
        case 'clear':
          pending.delete(requestKey());
          sideDrafts.delete(requestKey());
          delete state.chats[chatKey()];
          save();
          showChat();
          return;
        case 'flip':
          flipped = !flipped;
          break;
        case 'restart':
          state.pos = 0;
          state.learned = [];
          flipped = false; hintShown = false;
          break;
        case 'learn':
        case 'next':
        case 'prev':
          if (op === 'learn') state.learned.push(state.pos);
          do {
            state.pos = (state.pos + (op === 'prev' ? -1 : 1) + state.cards.length) % state.cards.length;
          } while (state.learned.length < state.cards.length && state.learned.includes(state.pos));
          flipped = false; hintShown = false;
          break;
        case 'start':
          state[kind] = testFrom(state.cards, state.cardDetails, timed);
          break;
        case 'verified':
          void window.redeCourseOpen(thread.course, 'assessments');
          return;
        case 'reset':
          {
            const history = ((state.practiceHistory ??= {})[kind] ??= []);
            history.unshift({
              date: test.finishedAt || Date.now(),
              total: test.questions.length,
              score: test.questions.filter((q, i) => test.responses[i] === q.a).length,
            });
            delete state[kind];
          }
          break;
        case 'option':
          test.responses[test.index] = test.questions[test.index].options[Number(num)];
          break;
        case 'previous':
          test.index--;
          break;
        case 'advance':
          test.index++;
          break;
        case 'submit':
          test.done = true;
          test.finishedAt = Date.now();
          break;
        default:
          return;
      }
      save();
      draw();
      if (view === 'edit' || view === 'topic') find('.fs-form input').select();
    };
    async function ask(prompt, depth, excerpt) {
      const id = chatKey();
      const request = requestKey();
      if (pending.has(request)) return;
      const token = Symbol();
      pending.set(request, token);
      if (!depth) sideDrafts.delete(request);
      const log = (state.chats[id] ||= []);
      const context = excerpt || quote || (kind === 'Notes' ? note().title + '\n' + note().body : body.innerText);
      const history = depth
        ? ''
        : log
            .slice(-6)
            .map((m) => m.role + ' ' + m.text)
            .join('\n')
            .slice(-3000);
      const instruction = depth
        ? [
            'Explain this optional detour in fewer than 160 words. Do not change the required syllabus or examination scope.',
            [
              'Use plain language and a familiar analogy, defining any technical terms.',
              'Explain why the idea works with one concrete example.',
              'Give a worked example with the intermediate reasoning and one edge case.',
              'State the underlying assumptions and explain a counterexample or limitation.',
              'Develop a precise argument or proof, then relate the result to an advanced application.',
            ][depth.level - 1],
            'Answer the question with a self-contained explanation. No headings.',
          ].join(' ')
        : '';
      log.push({ role: 'You', text: prompt });
      save();
      showChat();
      let response;
      try {
        const text = await window.redeAsk(
          `${instruction}\nStudy material:\n${context.slice(0, 10000)}\n${history}\nQuestion: ${prompt}`,
          thread,
          depth,
        );
        response = { role: 'Tutor', text, depth, reference: sourceOf({ date: Date.now() }, 'Tutor') };
      } catch (error) {
        response = { role: 'Error', text: error.message || String(error) };
      }
      if (pending.get(request) !== token) return;
      pending.delete(request);
      // Keep edits made in another panel while the tutor was working.
      const current = read(thread);
      if (!current.chats[id]) return;
      current.chats[id].push(response);
      state = current;
      save();
      mounted?.(key(thread), id);
    }
    root.onsubmit = async (event) => {
      event.preventDefault();
      const form = event.target;
      const [a, b] = form.elements;
      if (form.dataset.form === 'topic') {
        const n = note();
        const draft = state.draft;
        const sections = splitTopics(n.body);
        const { index, title, body: text, originalSection } = draft;
        const same = (part) => part && n.body.slice(part.start, part.end).trim() === originalSection.trim();
        let section = sections[index];
        if (originalSection && !same(section)) {
          const matches = sections.filter(same);
          if (matches.length !== 1) {
            form.querySelector('.fs-draft-error').textContent = matches.length
              ? 'This section now appears more than once, so it can’t be updated safely. Copy your text, then cancel and edit the right section.'
              : 'This section was changed or removed while you were editing. Copy your text, then cancel and check the note.';
            return;
          }
          section = matches[0];
        }
        const before = section ? n.body.slice(0, section.start) : n.body.trimEnd() + (n.body.trim() ? '\n\n' : '');
        const after = section ? n.body.slice(section.end) : '';
        const replacement = (section?.marker || '## ') + title.trim() + (text.trim() ? '\n\n' + text.trim() : '');
        delete state.draft;
        updateNote(n.title, before + replacement + (after ? '\n\n' + after : ''), draft.references || n.references || []);
        save();
        void window.redeMedia?.resolve(note().body, thread);
        view = '';
        draw();
        jump(section ? sections.indexOf(section) : sections.length);
        return;
      } else if (form.dataset.form === 'edit') {
        const draft = state.draft;
        if (draft?.create) state.active = state.notes.push({ title: '', body: '', versions: [], references: draft.references || [] }) - 1;
        delete state.draft;
        updateNote(
          form.querySelector('input').value.trim() || 'Untitled note',
          form.querySelector('textarea').value,
          draft?.references || note().references || [],
        );
        save();
        void window.redeMedia?.resolve(note().body, thread);
      } else if (form.dataset.form === 'card') {
        if (!a.value.trim() || !b.value.trim()) return;
        const merged = window.redeNotes.mergeCards(state.cards, state.cardDetails, [{q:a.value.trim(), a:b.value.trim(), why:form.elements[2].value.trim(), hint:form.elements[3].value.trim()}]);
        state.cards = merged.cards; state.cardDetails = merged.details;
        if (merged.added) state.pos = state.cards.length - 1;
        notice = window.redeNotes.addedText(merged);
        flipped = false; hintShown = false;
        save();
      } else {
        const prompt = a.value.trim();
        if (!prompt) return;
        return ask(prompt);
      }
      view = draftView();
      draw();
    };
    mediaChanged = ({id, marker}) => {
      if (id !== thread.id || !root.isConnected || view || kind !== 'Notes') return;
      state.media = read(thread).media;
      const top = body.scrollTop;
      body.querySelectorAll('.rede-media').forEach(box => {
        if (box.dataset.kind !== marker.kind || box.dataset.words.trim().toLowerCase() !== marker.words.trim().toLowerCase()) return;
        const wrapper = document.createElement('div'); wrapper.innerHTML = window.redeMedia.html(marker, state); box.replaceWith(wrapper.firstElementChild);
      });
      body.scrollTop = top;
      void window.redeMedia.hydrate(body, {thread});
    };
    draftChanged = id => {
      if (id !== thread.id || !root.isConnected || kind !== 'Notes') return;
      const latest = read(thread);
      if (draftSnapshot(latest.draft) === loadedDraft || (view && view !== 'proposal')) return;
      const top = body.scrollTop, shown = view;
      state = latest; loadedDraft = draftSnapshot(state.draft); view = draftView();
      suppressResume = true; draw(); suppressResume = false;
      if (view === shown) body.scrollTop = top;
    };
    mounted = (storageKey, id) => {
      if (storageKey !== key(thread) || !root.isConnected) return;
      const editing = !!state.draft || view === 'edit' || view === 'topic';
      const active = state.active;
      state = read(thread); loadedDraft = draftSnapshot(state.draft);
      if (kind === 'Notes' && editing && state.notes[active]) state.active = active;
      if (kind === 'Notes' && id === null && !editing) { view = draftView(); draw(); return; }
      if (id !== chatKey() || chat.hidden) return;
      const input = chat.querySelector('input');
      const selection = input === document.activeElement && [input.selectionStart, input.selectionEnd];
      const selectedText = quote;
      showChat();
      if (selectedText) useQuote(selectedText);
      if (selection) {
        const next = chat.querySelector('input');
        next.focus({ preventScroll: true });
        next.setSelectionRange(...selection);
      }
    };
    draw();
    if (kind === 'Notes' && navigation?.threadId === thread.id && navigation.section) {
      const section = navigation.section; delete navigation.section;
      const matches = splitTopics(note().body).map((p, i) => ({p, i})).filter(x => x.p.title === section);
      if (matches.length === 1) jump(matches[0].i);
    }
    if (timed) timer = setInterval(tick, 1000);
  };
})();

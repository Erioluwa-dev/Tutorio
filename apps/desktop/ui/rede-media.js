(() => {
  'use strict';
  const esc = value => String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
  const key = marker => marker.kind + ':' + marker.words.trim().toLowerCase();
  const image = value => typeof value === 'string' && /^data:image\/(?:png|jpeg|webp);base64,[a-z0-9+/]+=*$/i.test(value) && new TextEncoder().encode(value).length <= 300 * 1024;
  const link = value => typeof value === 'string' && /^https?:\/\//i.test(value);
  const picture = p => p && image(p.data) && link(p.page) && ['title','credit','license'].every(k => typeof p[k] === 'string') ? {data:p.data, title:p.title, page:p.page, credit:p.credit, license:p.license} : null;
  const video = v => v && typeof v.id === 'string' && /^[\w-]{11}$/.test(v.id) && link(v.url) && ['title','channel'].every(k => typeof v[k] === 'string') && image(v.thumb) ? {id:v.id, url:v.url, title:v.title, channel:v.channel, thumb:v.thumb} : null;
  const invoke = (name, args) => window.__TAURI__.core.invoke(name, args);
  const desktop = () => !!window.__TAURI__?.core?.invoke;
  const attrs = m => `data-kind="${esc(m.kind)}" data-words="${esc(m.words)}"`;
  function html(marker, study) {
    const m = marker || {}, item = study?.media?.[key(m)];
    const p = m.kind === 'picture' && picture(item), v = m.kind === 'video' && video(item);
    let content;
    if (p) content = `<figure><img src="${esc(p.data)}" alt="${esc(p.title)}"><figcaption>Picture: ${esc(p.title)}. ${esc(p.credit)}, ${esc(p.license)}. <button type="button" data-media="source">Open source</button></figcaption></figure><button type="button" data-media="choose">Choose another</button> <button type="button" data-media="remove">Remove</button>`;
    else if (v) content = `<figure><img src="${esc(v.thumb)}" alt=""><figcaption><strong>${esc(v.title)}</strong><br>${esc(v.channel)}</figcaption></figure><button type="button" data-media="watch">Watch on YouTube</button> <button type="button" data-media="remove">Remove</button>`;
    else if (m.kind === 'picture') content = `<button type="button" data-media="find">Find a picture</button>`;
    else content = `<button type="button" data-media="search-video">Find a video on YouTube</button> <label>Paste a YouTube link <input type="url" data-media-input="video"></label> <button type="button" data-media="add-video">Add</button>`;
    return `<div class="rede-media" ${attrs(m)}>${content}<div class="rede-media-result" aria-live="polite"></div></div>`;
  }
  function store(thread, marker, item) {
    const id = typeof thread === 'string' ? thread : thread?.id;
    const study = id && window.redeStorage.getStudy(id);
    if (!study) return false;
    const media = {...study.media};
    const k = key(marker);
    if (item === null) delete media[k];
    else {
      const valid = marker.kind === 'picture' ? picture(item) : video(item);
      if (!valid) return false;
      if (!Object.hasOwn(media, k) && Object.keys(media).length >= 12) {
        const used = new Set((study.notes || []).flatMap(n => window.redeNotes.findMedia(n.body).map(key)));
        for (const old of Object.keys(media)) if (!used.has(old)) { delete media[old]; if (Object.keys(media).length < 12) break; }
      }
      if (!Object.hasOwn(media, k) && Object.keys(media).length >= 12) return false;
      Object.defineProperty(media, k, {value:valid, enumerable:true, writable:true, configurable:true});
    }
    study.media = media;
    window.redeStorage.setStudy(id, study);
    window.dispatchEvent(new CustomEvent('rede-media-changed', {detail:{id, marker}}));
    return true;
  }
  const mathCache = new Map(), generations = new WeakMap();
  async function hydrate(root, {thread} = {}) {
    if (!root) return;
    const generation = (generations.get(root) || 0) + 1; generations.set(root, generation);
    const nodes = [...root.querySelectorAll('[data-math]')];
    const missing = new Map();
    for (const node of nodes) {
      const item = {latex:node.dataset.math, block:node.classList.contains('rm-block')};
      const k = JSON.stringify(item);
      if (!mathCache.has(k)) missing.set(k, item);
    }
    if (desktop()) for (let items = [...missing.values()]; items.length; items = items.slice(100)) {
      const batch = items.slice(0, 100);
      try {
        const result = await invoke('rede_math', {items:batch});
        if (generations.get(root) !== generation || !root.isConnected) return;
        batch.forEach((item, i) => { if (typeof result?.[i] === 'string' || result?.[i] === null) mathCache.set(JSON.stringify(item), result[i]); });
      } catch { /* Leave readable maths in place. */ }
    }
    if (generations.get(root) !== generation || !root.isConnected) return;
    for (const node of nodes) {
      if (!root.contains(node)) continue;
      const svg = mathCache.get(JSON.stringify({latex:node.dataset.math, block:node.classList.contains('rm-block')}));
      if (typeof svg !== 'string' || !/^\s*<svg\b/i.test(svg)) continue;
      const img = document.createElement('img'); img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg); img.alt = node.dataset.math; img.className = 'rede-math-image'; node.replaceChildren(img);
    }
    root.querySelectorAll('.rede-media').forEach(box => {
      box.onclick = async event => {
        const button = event.target.closest('[data-media]'); if (!button || !box.contains(button)) return;
        const action = button.dataset.media, marker = {kind:box.dataset.kind, words:box.dataset.words};
        const result = box.querySelector('.rede-media-result');
        if (!desktop()) { result.textContent = 'The desktop app finds pictures and videos.'; return; }
        const current = () => window.redeStorage.getStudy(typeof thread === 'string' ? thread : thread?.id);
        const refresh = () => { if (!box.isConnected) return; const wrapper = document.createElement('div'); wrapper.innerHTML = html(marker, current()); const next = wrapper.firstElementChild; box.replaceWith(next); void hydrate(root, {thread}); };
        const fail = error => { const message = String(error?.message || error || ''); result.textContent = /mock exam/i.test(message) ? message : 'Picture search is busy. Try again in a minute.'; };
        try {
          if (action === 'source' || action === 'watch') { const item = current()?.media?.[key(marker)]; if (item) await invoke('rede_open_link', {url:action === 'source' ? item.page : item.url}); }
          else if (action === 'remove') { store(thread, marker, null); refresh(); }
          else if (action === 'search-video') await invoke('open_concept_video_search', {topic:marker.words.slice(0, 150)});
          else if (action === 'add-video') {
            const url = box.querySelector('[data-media-input=video]').value;
            const found = await invoke('rede_video_check', {urls:[url]});
            if (!video(found?.[0])) result.textContent = "That isn't a YouTube video I can open. Check the link.";
            else if (store(thread, marker, found[0])) refresh();
            else result.textContent = 'There is no room for more media in this note.';
          } else if (action === 'find' || action === 'choose' || action === 'retry') {
            const query = box.querySelector('[data-media-input=words]')?.value.trim() || marker.words;
            result.textContent = 'Searching for pictures...';
            const found = (await invoke('rede_find_pictures', {query, limit:4}) || []).map(picture).filter(Boolean).slice(0, 4);
            if (!box.isConnected) return;
            if (!found.length) { result.innerHTML = `<p>I couldn't find a free picture for this. Try other words.</p><label>Words <input data-media-input="words" value="${esc(query)}"></label> <button type="button" data-media="retry">Search</button>`; return; }
            result.innerHTML = '<div class="rede-media-choices"></div>';
            const choices = result.firstElementChild;
            found.forEach(p => { const choice = document.createElement('button'); choice.type = 'button'; choice.innerHTML = `<img src="${esc(p.data)}" alt="">${esc(p.title)}`; choice.onclick = () => { if (store(thread, marker, p)) refresh(); else result.textContent = 'There is no room for more media in this note.'; }; choices.append(choice); });
          }
        } catch (error) { if (action === 'find' || action === 'choose' || action === 'retry') fail(error); else result.textContent = /mock exam/i.test(String(error?.message || error)) ? String(error?.message || error) : action === 'add-video' ? "That isn't a YouTube video I can open. Check the link." : String(error?.message || error); }
      };
    });
  }
  async function resolve(body, thread) {
    try {
      if (!desktop()) return;
      for (const marker of window.redeNotes.findMedia(body)) {
        if (marker.kind !== 'picture') continue;
        const id = typeof thread === 'string' ? thread : thread?.id;
        if (window.redeStorage.getStudy(id)?.media?.[key(marker)]) continue;
        try {
          const found = await invoke('rede_find_pictures', {query:marker.words, limit:4});
          const item = (found || []).map(picture).find(Boolean);
          const latest = window.redeStorage.getStudy(id);
          if (item && latest?.notes?.some(n => window.redeNotes.findMedia(n.body).some(m => key(m) === key(marker))) && !latest.media?.[key(marker)]) store(thread, marker, item);
        } catch { /* A lookup never stops saving. */ }
      }
    } catch { /* A lookup never stops saving. */ }
  }
  document.addEventListener('click', event => {
    const anchor = event.target.closest?.('[data-external]'); if (!anchor) return;
    event.preventDefault();
    if (desktop() && link(anchor.href)) void invoke('rede_open_link', {url:anchor.href}).catch(() => {});
  });
  window.redeMedia = {html, hydrate, resolve};
})();

(() => {
  'use strict';
  const escape = (value) => String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
  const escapeChar = (value) => value === '&' ? '&amp;' : value === '<' ? '&lt;' : value === '>' ? '&gt;' : value === '"' ? '&quot;' : value === "'" ? '&#39;' : value;
  const mathText = (value) => value.replace(/\\(?:text|mathrm|operatorname)\{([^{}]*)\}/g, '$1').replace(/\\frac\{([^{}]*)\}\{([^{}]*)\}/g, '$1/$2').replace(/\\sqrt\{([^{}]*)\}/g, '√$1').replace(/\\([A-Za-z]+)/g, '$1').replace(/[{}]/g, '').trim();
  const validLink = (href) => /^https?:/i.test(href.trim());
  const imageData = (src) => /^data:image\/(?:png|jpeg|webp|gif);base64,[a-z0-9+/]+=*$/i.test(src.trim());
  const closeAt = (text, token, start) => text.indexOf(token, start);

  function inline(source) {
    let out = '';
    let i = 0;
    while (i < source.length) {
      const ch = source[i];
      if (ch === '`') {
        const end = closeAt(source, '`', i + 1);
        if (end > i + 1 && !source.slice(i + 1, end).includes('\n')) {
          out += `<code>${escape(source.slice(i + 1, end))}</code>`; i = end + 1; continue;
        }
      }
      if (ch === '$') {
        const end = closeAt(source, '$', i + 1);
        if (end > i + 1 && !source.slice(i + 1, end).includes('\n')) {
          const raw = source.slice(i + 1, end); const latex = raw.trim();
          // "$5 and $10" and "$5-$10" are money: the closing sign follows a space or touches a digit.
          const money = /^\S.*\s$/.test(raw) || /\d/.test(source[end + 1] || '');
          if (latex && !money) { out += `<span class="rm-math" data-math="${escape(latex)}">${escape(mathText(latex))}</span>`; i = end + 1; continue; }
        }
      }
      if (ch === '\\' && source[i + 1] === '(') {
        const end = closeAt(source, '\\)', i + 2); const latex = end > 0 ? source.slice(i + 2, end).trim() : '';
        if (latex && !latex.includes('\n')) { out += `<span class="rm-math" data-math="${escape(latex)}">${escape(mathText(latex))}</span>`; i = end + 2; continue; }
      }
      if (ch === '!' && source[i + 1] === '[' || ch === '[') {
        const image = ch === '!';
        const open = i + (image ? 2 : 1);
        const labelEnd = closeAt(source, ']', open);
        if (labelEnd >= open && source[labelEnd + 1] === '(') {
          let urlEnd = -1; let depth = 1;
          for (let j = labelEnd + 2; j < source.length; j++) {
            if (source[j] === '(') depth++;
            else if (source[j] === ')' && --depth === 0) { urlEnd = j; break; }
          }
          if (urlEnd > labelEnd + 2) {
            const label = source.slice(open, labelEnd);
            const href = source.slice(labelEnd + 2, urlEnd).trim();
            if (image) {
              if (imageData(href)) out += `<img class="rm-image" src="${escape(href)}" alt="${escape(label)}" loading="lazy">`;
              else if (validLink(href)) out += `<a href="${escape(href)}" data-external rel="noopener noreferrer" target="_blank">${escape(label)}</a>`;
              else out += escape(label);
            } else if (validLink(href)) out += `<a href="${escape(href)}" data-external rel="noopener noreferrer" target="_blank">${inline(label)}</a>`;
            else out += escape(label);
            i = urlEnd + 1; continue;
          }
        }
      }
      if (ch === '*' && source[i + 1] === '*') {
        const end = closeAt(source, '**', i + 2);
        if (end > i + 2 && !source.slice(i + 2, end).includes('\n')) { out += `<strong>${inline(source.slice(i + 2, end))}</strong>`; i = end + 2; continue; }
      } else if (ch === '*' && source[i + 1] !== '*') {
        const end = closeAt(source, '*', i + 1);
        if (end > i + 1 && !source.slice(i + 1, end).includes('\n') && source[i + 1] !== ' ') { out += `<em>${inline(source.slice(i + 1, end))}</em>`; i = end + 1; continue; }
      }
      out += escapeChar(ch); i += 1;
    }
    return out;
  }

  function cells(line) {
    let s = line.trim();
    if (s.startsWith('|')) s = s.slice(1);
    if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
    const result = []; let value = ''; let code = false; let math = false;
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '\\' && i + 1 < s.length) { value += s[++i]; continue; }
      if (c === '`') code = !code; else if (c === '$' && !code) math = !math;
      if (c === '|' && !code && !math) { result.push(value.trim()); value = ''; } else value += c;
    }
    result.push(value.trim()); return result;
  }
  const isSep = (line) => cells(line).length >= 2 && cells(line).every((cell) => /^:?-{2,}:?$/.test(cell));
  function table(lines) {
    const heads = cells(lines[0]); const aligns = cells(lines[1]).map((v) => v.startsWith(':') && v.endsWith(':') ? 'center' : v.endsWith(':') ? 'end' : 'start');
    let html = '<div class="rm-table-wrap"><table class="rm-table"><thead><tr>';
    heads.forEach((value, i) => { html += `<th class="align-${aligns[i] || 'start'}">${inline(value)}</th>`; });
    html += '</tr></thead><tbody>';
    for (const row of lines.slice(2)) { if (!row.includes('|')) continue; const values = cells(row); html += '<tr>'; heads.forEach((_, i) => { html += `<td class="align-${aligns[i] || 'start'}">${inline(values[i] || '')}</td>`; }); html += '</tr>'; }
    return html + '</tbody></table></div>';
  }
  const listMarker = (line) => { const m = /^( *)([-*+]\s+|\d+[.)]\s+)(.*)$/.exec(line); return m ? { indent: m[1].length, ordered: /^\d/.test(m[2]), start: parseInt(m[2], 10), text: m[3] } : null; };
  function list(lines) {
    let out = ''; let rootType = null; let current = null; let nestedType = null; let nestedItems = [];
    const flushNested = () => { if (nestedItems.length) current += `<${nestedType}>${nestedItems.map((v) => `<li>${inline(v)}</li>`).join('')}</${nestedType}>`; nestedItems = []; nestedType = null; };
    const flush = () => { if (current !== null) { flushNested(); out += `<li>${current}</li>`; current = null; } };
    for (const line of lines) {
      const m = listMarker(line); if (!m) continue;
      const type = m.ordered ? 'ol' : 'ul';
      if (m.indent >= 2 && current !== null) { if (nestedType && nestedType !== type) flushNested(); nestedType = type; nestedItems.push(m.text); continue; }
      flush(); if (rootType !== type) { if (rootType) out += `</${rootType}>`; rootType = type; out += m.ordered && m.start !== 1 ? `<ol start="${m.start}">` : `<${type}>`; }
      current = inline(m.text);
    }
    flush(); if (rootType) out += `</${rootType}>`; return out;
  }
  function render(text, options = {}) {
    if (options.inline) return inline(String(text ?? ''));
    const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n'); let out = '';
    for (let i = 0; i < lines.length;) {
      const line = lines[i]; if (!line.trim()) { i++; continue; }
      const fence = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
      if (fence) { const start = ++i; while (i < lines.length && !new RegExp(`^\\s*${fence[1][0]}{${fence[1].length},}\\s*$`).test(lines[i])) i++; out += `<pre><code>${escape(lines.slice(start, i).join('\n'))}</code></pre>`; if (i < lines.length) i++; continue; }
      if (/^\s*(?:---+|\*\*\*+|___+)\s*$/.test(line)) { out += '<hr>'; i++; continue; }
      const heading = /^(#{1,4})[ \t]+(.*)$/.exec(line);
      if (heading) { const tag = heading[1].length <= 2 ? 'h3' : 'h4'; out += `<${tag}>${inline(heading[2])}</${tag}>`; i++; continue; }
      if (/^\s*>/.test(line)) {
        const quoted = []; while (i < lines.length && /^\s*>/.test(lines[i])) quoted.push(lines[i++].replace(/^\s*> ?/, ''));
        const callout = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*(.*)$/i.exec(quoted[0] || '');
        if (callout) { const kind = callout[1].toLowerCase(); const title = kind[0].toUpperCase() + kind.slice(1); const rest = [callout[2], ...quoted.slice(1)].filter(Boolean).join('\n'); out += `<blockquote class="rm-callout" data-callout="${kind}"><p class="rm-callout-title">${title}</p>${rest ? `<p>${inline(rest)}</p>` : ''}</blockquote>`; }
        else out += `<blockquote><p>${inline(quoted.join('\n'))}</p></blockquote>`;
        continue;
      }
      if (i + 1 < lines.length && line.includes('|') && isSep(lines[i + 1])) {
        const rows = [line, lines[i + 1]]; i += 2; while (i < lines.length && lines[i].trim() && lines[i].includes('|')) rows.push(lines[i++]); out += table(rows); continue;
      }
      if (listMarker(line)) { const chunk = []; 
        while (i < lines.length) {
          if (listMarker(lines[i])) { chunk.push(lines[i++]); continue; }
          // Blank lines between items keep one list.
          let next = i; while (next < lines.length && !lines[next].trim()) next++;
          if (next === i || next >= lines.length || !listMarker(lines[next])) break;
          i = next;
        }
        out += list(chunk); continue; }
      const opener = /^\s*(\$\$|\\\[)/.exec(line);
      if (opener) {
        const closer = opener[1] === '$$' ? '$$' : '\\]';
        const first = line.trimStart().slice(2); const body = [];
        let end = i, rest = first, at = rest.indexOf(closer);
        // Display maths never holds a blank line, so an unclosed opener stops there.
        while (at < 0 && end + 1 < lines.length && lines[end + 1].trim()) { body.push(rest); rest = lines[++end]; at = rest.indexOf(closer); }
        if (at >= 0 && !(closer === '\\]' && /^\s*\d[\d,\s-]*$/.test(rest.slice(0, at)))) {
          body.push(rest.slice(0, at)); i = end + 1;
          const latex = body.join('\n').trim(), tail = rest.slice(at + closer.length);
          out += `<div class="rm-math rm-block" data-math="${escape(latex)}">${escape(mathText(latex))}</div>`;
          if (tail.trim()) out += `<p>${inline(tail.trim())}</p>`;
          continue;
        }
        out += `<p>${escape(line)}</p>`; i++; continue;
      }
      out += `<p>${inline(line)}</p>`; i++;
    }
    return out;
  }
  window.redeMarkdown = { render, escape };
})();

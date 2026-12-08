'use strict';

// Port of apps/web/src/lib/outline-parse.ts (A-003) so a pasted outline reads the same on desktop. It is a port, not an
// import, because the webview loads plain scripts and cannot reach web code. Keep the two in step: the same test cases
// run against both (run-pane/src/outline-parse.test.ts). Pure and deterministic: the student confirms the result.

const OUTLINE_MAX_MODULES = 50;
const OUTLINE_MAX_TOPICS = 100;
const OUTLINE_MAX_TITLE = 120;
const OUTLINE_CATCH_ALL = 'Outline';
const OUTLINE_TAB_WIDTH = 4;
const OUTLINE_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

const outlineClean = (raw) => raw.replace(/\s+/g, ' ').trim().slice(0, OUTLINE_MAX_TITLE);

function outlineTextOf(fragment) {
  return outlineClean(
    fragment
      .replace(/<[^>]*>/g, '')
      .replace(/&(#\d+|[a-z]+);/gi, (whole, name) => {
        if (name.startsWith('#')) {
          const code = Number(name.slice(1));
          return Number.isInteger(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : '';
        }
        return OUTLINE_ENTITIES[name.toLowerCase()] ?? whole;
      }),
  );
}

/** Shallowest depth becomes modules; everything deeper becomes a topic of the module above it. */
function outlineGroup(items) {
  if (items.length === 0) return { modules: [] };
  const top = Math.min(...items.map((item) => item.depth));
  const modules = [];
  for (const item of items) {
    if (item.depth === top) {
      if (modules.length < OUTLINE_MAX_MODULES) modules.push({ title: item.title, topics: [] });
      continue;
    }
    // A deeper line before any module has nothing to hang from, so it gets a catch-all module.
    let current = modules[modules.length - 1];
    if (current === undefined) {
      current = { title: OUTLINE_CATCH_ALL, topics: [] };
      modules.push(current);
    }
    if (current.topics.length < OUTLINE_MAX_TOPICS) current.topics.push(item.title);
  }
  return { modules };
}

function outlineFromHtml(html) {
  // Script and style bodies are not headings and not student text; drop them before matching.
  const body = html.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, '');
  const items = [];
  for (const match of body.matchAll(/<h([1-3])\b[^>]*>([\s\S]*?)<\/h\1>/gi)) {
    const title = outlineTextOf(match[2] ?? '');
    if (title !== '') items.push({ depth: Number(match[1]), title });
  }
  return items;
}

function outlineFromText(text) {
  const items = [];
  for (const line of text.split(/\r?\n/)) {
    if (line.trim() === '') continue;
    const indent = (/^[ \t]*/.exec(line)?.[0] ?? '').replace(/\t/g, ' '.repeat(OUTLINE_TAB_WIDTH)).length;
    let rest = line.trim();
    let depth = Math.floor(indent / 2);
    const hashes = /^(#{1,6})\s+(.*)$/.exec(rest);
    const numbered = /^(\d+(?:\.\d+)*)[.)]?\s+(.*)$/.exec(rest);
    if (hashes !== null) {
      depth = (hashes[1] ?? '#').length - 1;
      rest = hashes[2] ?? '';
    } else if (numbered !== null) {
      // "1.2.3" is three levels deep whatever its indent.
      depth = (numbered[1] ?? '').split('.').length - 1;
      rest = numbered[2] ?? '';
    } else {
      rest = rest.replace(/^(?:[-*•–]|[a-z][.)])\s+/i, '');
    }
    const title = outlineClean(rest);
    if (title !== '') items.push({ depth, title });
  }
  return items;
}

/** Turns pasted rich text (heading levels h1 to h3) or plain text (numbering, bullets, indent, # marks) into modules and topics. */
function parseOutline(input) {
  const fromHeadings = input.html === undefined ? [] : outlineFromHtml(input.html);
  return outlineGroup(fromHeadings.length > 0 ? fromHeadings : outlineFromText(input.text));
}

/** Same wording as the web "Check your outline" step. */
function outlineSummary(outline) {
  const topics = outline.modules.reduce((count, module) => count + module.topics.length, 0);
  if (outline.modules.length === 0) return 'No outline found yet. Headings, numbered lines or bullets work best.';
  const modules = outline.modules.length;
  return `Found ${modules} ${modules === 1 ? 'module' : 'modules'} and ${topics} ${topics === 1 ? 'topic' : 'topics'}. Check them below, then confirm.`;
}

/** One title per line, topics indented two spaces: the form the student edits and the roadmap planner reads. */
function outlineToText(outline) {
  return outline.modules
    .flatMap((module) => [module.title, ...module.topics.map((topic) => `  ${topic}`)])
    .join('\n');
}

/**
 * Whether a paste into the syllabus box should open the Check your outline step. Prose, one line or a flat list with no
 * markers stays as typed: a student pasting a sentence must not be interrupted.
 */
function looksLikeOutline(input) {
  const outline = parseOutline(input);
  if (outline.modules.some((module) => module.topics.length > 0)) return true;
  const lines = input.text.split(/\r?\n/).filter((line) => line.trim() !== '');
  return lines.length >= 2 && lines.every((line) => /^\s*(?:#{1,6}\s|\d+(?:\.\d+)*[.)]?\s|[-*•–]\s)/.test(line));
}

if (typeof module !== 'undefined') module.exports = { parseOutline, outlineSummary, outlineToText, looksLikeOutline };

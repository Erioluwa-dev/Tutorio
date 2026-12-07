export interface OutlineModule {
  title: string;
  topics: string[];
}
export interface Outline {
  modules: OutlineModule[];
}

const MAX_MODULES = 50;
const MAX_TOPICS = 100;
const MAX_TITLE = 120;
const CATCH_ALL = "Outline";

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

const clean = (raw: string): string => raw.replace(/\s+/g, " ").trim().slice(0, MAX_TITLE);

function textOf(fragment: string): string {
  return clean(
    fragment
      .replace(/<[^>]*>/g, "")
      .replace(/&(#\d+|[a-z]+);/gi, (whole, name: string) => {
        if (name.startsWith("#")) {
          const code = Number(name.slice(1));
          return Number.isInteger(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : "";
        }
        return ENTITIES[name.toLowerCase()] ?? whole;
      }),
  );
}

interface Item {
  depth: number;
  title: string;
}

/** Shallowest depth becomes modules; everything deeper becomes a topic of the module above it. */
function group(items: Item[]): Outline {
  if (items.length === 0) return { modules: [] };
  const top = Math.min(...items.map((i) => i.depth));
  const modules: OutlineModule[] = [];
  for (const item of items) {
    if (item.depth === top) {
      if (modules.length < MAX_MODULES) modules.push({ title: item.title, topics: [] });
      continue;
    }
    // A deeper line before any module has nothing to hang from, so it gets a catch-all module.
    let current = modules[modules.length - 1];
    if (current === undefined) {
      current = { title: CATCH_ALL, topics: [] };
      modules.push(current);
    }
    if (current.topics.length < MAX_TOPICS) current.topics.push(item.title);
  }
  return { modules };
}

function fromHtml(html: string): Item[] {
  // Script and style bodies are not headings and not student text; drop them before matching.
  const body = html.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, "");
  const items: Item[] = [];
  for (const m of body.matchAll(/<h([1-3])\b[^>]*>([\s\S]*?)<\/h\1>/gi)) {
    const title = textOf(m[2] ?? "");
    if (title !== "") items.push({ depth: Number(m[1]), title });
  }
  return items;
}

const TAB_WIDTH = 4;

function fromText(text: string): Item[] {
  const items: Item[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (line.trim() === "") continue;
    const indent = (/^[ \t]*/.exec(line)?.[0] ?? "").replace(/\t/g, " ".repeat(TAB_WIDTH)).length;
    let rest = line.trim();
    let depth = Math.floor(indent / 2);
    const hashes = /^(#{1,6})\s+(.*)$/.exec(rest);
    const numbered = /^(\d+(?:\.\d+)*)[.)]?\s+(.*)$/.exec(rest);
    if (hashes !== null) {
      depth = (hashes[1] ?? "#").length - 1;
      rest = hashes[2] ?? "";
    } else if (numbered !== null) {
      // "1.2.3" is three levels deep whatever its indent.
      depth = (numbered[1] ?? "").split(".").length - 1;
      rest = numbered[2] ?? "";
    } else {
      rest = rest.replace(/^(?:[-*•–]|[a-z][.)])\s+/i, "");
    }
    const title = clean(rest);
    if (title !== "") items.push({ depth, title });
  }
  return items;
}

/**
 * Turns pasted rich text (heading levels h1 to h3) or plain text (numbering, bullets, indent, # marks) into
 * modules and topics. Pure and deterministic: the student confirms the result before anything is saved.
 */
export function parseOutline(input: { html?: string | undefined; text: string }): Outline {
  const fromHeadings = input.html === undefined ? [] : fromHtml(input.html);
  return group(fromHeadings.length > 0 ? fromHeadings : fromText(input.text));
}

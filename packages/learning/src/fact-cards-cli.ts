// Imports reviewed fact cards for a module (E-016, D-25). A person writes or approves the cards; nothing is generated here.
//   bun --env-file=../../.env.local src/fact-cards-cli.ts import <cards.txt> [--dry-run]     (run from packages/learning)
//
// File format: a header line starts a module, and the paragraphs under it (separated by blank lines) are its cards.
//   # UNILAG:COS101 | Introduction to Computing Sciences
//   A computer is an electronic device that accepts data, processes it and produces output.
//
//   An operating system is system software that manages hardware and runs application programs.
// Lines starting with `//` are comments. Importing the same file twice adds nothing: a card whose text is already stored
// for that module is skipped, so a reviewer can add cards to the file and import again.
import { readFileSync } from "node:fs";
import { createDb, insertFactCard, listFactCardsBySyllabus, type Db } from "@tutorio/db";

export interface ParsedFactCard {
  syllabusCode: string;
  subject: string;
  text: string;
}

const HEADER = /^#\s*([A-Za-z0-9_-]+:[A-Za-z0-9_-]+)\s*\|\s*(.+)$/;
const squash = (s: string): string => s.replace(/\s+/g, " ").trim();

/** Cards from the text file. Throws on text before the first header or a malformed header, naming the line. */
export function parseFactCards(text: string): ParsedFactCard[] {
  const cards: ParsedFactCard[] = [];
  let module: { syllabusCode: string; subject: string } | null = null;
  let paragraph: string[] = [];
  const flush = (): void => {
    const body = squash(paragraph.join(" "));
    paragraph = [];
    if (body === "") return;
    if (module === null) throw new Error("fact card text before the first '# INSTITUTION:CODE | Subject' header");
    cards.push({ ...module, text: body });
  };
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (line.startsWith("//")) return;
    if (line.startsWith("#")) {
      flush();
      const m = HEADER.exec(line);
      if (m === null) throw new Error(`line ${String(i + 1)}: header must look like '# UNILAG:COS101 | Subject'`);
      module = { syllabusCode: (m[1] ?? "").toUpperCase(), subject: squash(m[2] ?? "") };
    } else if (line === "") flush();
    else paragraph.push(line);
  });
  flush();
  return cards;
}

export interface ImportSummary {
  added: number;
  skipped: number;
}

/** Stores the cards that are not already stored for their module (matched on text, ignoring spacing and case). */
export async function importFactCards(db: Db, cards: readonly ParsedFactCard[], opts: { dryRun?: boolean } = {}): Promise<ImportSummary> {
  const known = new Map<string, Set<string>>();
  const summary: ImportSummary = { added: 0, skipped: 0 };
  for (const card of cards) {
    let texts = known.get(card.syllabusCode);
    if (texts === undefined) {
      texts = new Set((await listFactCardsBySyllabus(db, card.syllabusCode)).map((c) => squash(c.text).toLowerCase()));
      known.set(card.syllabusCode, texts);
    }
    const key = card.text.toLowerCase();
    if (texts.has(key)) {
      summary.skipped++;
      continue;
    }
    texts.add(key);
    if (opts.dryRun !== true) await insertFactCard(db, { syllabusCode: card.syllabusCode, subject: card.subject, text: card.text });
    summary.added++;
  }
  return summary;
}

if (import.meta.main) {
  const [command, file, ...flags] = process.argv.slice(2);
  if (command !== "import" || file === undefined) throw new Error("usage: fact-cards-cli import <cards.txt> [--dry-run]");
  const url = process.env["DATABASE_URL"];
  if (url === undefined || url === "") throw new Error("DATABASE_URL is not set; add it to the repo-root .env.local");
  const cards = parseFactCards(readFileSync(file, "utf8"));
  const dryRun = flags.includes("--dry-run");
  const summary = await importFactCards(createDb(url), cards, { dryRun });
  console.log(`${dryRun ? "would add" : "added"} ${String(summary.added)} fact cards, skipped ${String(summary.skipped)} already stored (${String(cards.length)} in the file)`);
  process.exit(0);
}

export const CHUNK_LIMITS = {
  /** Target size of a chunk, in characters. Chunks end on paragraph or sentence boundaries where possible. */
  targetChars: 1200,
  /** No chunk is ever longer than this. */
  maxChars: 1800,
  /** A document produces at most this many chunks. */
  maxChunks: 400,
} as const;

/** Splits text into the sentences of a paragraph, keeping the punctuation. */
function sentences(paragraph: string): string[] {
  return paragraph.match(/[^.!?。]+(?:[.!?。]+["')\]]*\s+|$)/g)?.map((s) => s.trim()).filter((s) => s !== "") ?? [paragraph];
}

/** Cuts a run with no usable boundary into pieces of at most `max` characters, at spaces where it can. */
function hardSplit(text: string, max: number): string[] {
  const out: string[] = [];
  let rest = text;
  while (rest.length > max) {
    const space = rest.lastIndexOf(" ", max);
    const cut = space > max / 2 ? space : max;
    out.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest !== "") out.push(rest);
  return out;
}

export interface PageOffset { page: number; start: number; end: number }
export interface TextChunk { text: string; pageFrom: number | null; pageTo: number | null }

export function pageOffsets(pages: readonly { page: number; text: string }[]): PageOffset[] {
  let start = 0;
  return pages.filter((p) => p.text !== "").map((p) => {
    const offset = { page: p.page, start, end: start + p.text.length };
    start = offset.end + 2;
    return offset;
  });
}

/**
 * Groups paragraphs into bounded chunks, splitting long paragraphs where they can safely break.
 * When provided, offsets mark the real PDF page of each piece, even when a chunk crosses a page boundary.
 */
export function chunkText(
  text: string,
  limits: { targetChars: number; maxChars: number; maxChunks: number } = CHUNK_LIMITS,
  offsets: readonly PageOffset[] = [],
): TextChunk[] {
  const sections = offsets.length === 0
    ? [{ text, page: null }]
    : offsets.map(({ page, start, end }) => ({ text: text.slice(start, end), page }));
  const chunks: TextChunk[] = [];
  let current: TextChunk | null = null;
  for (const section of sections) {
    const paragraphs = section.text.split(/\n\s*\n/).map((p) => p.trim()).filter((p) => p !== "");
    for (const paragraph of paragraphs) {
      const pieces = paragraph.length <= limits.maxChars
        ? [paragraph]
        : sentences(paragraph).flatMap((s) => s.length <= limits.maxChars ? [s] : hardSplit(s, limits.maxChars));
      for (const piece of pieces) {
        if (current !== null && current.text.length + 2 + piece.length > Math.min(limits.targetChars, limits.maxChars)) {
          chunks.push(current);
          if (chunks.length === limits.maxChunks) return chunks;
          current = null;
        }
        if (current === null) {
          current = { text: piece, pageFrom: section.page, pageTo: section.page };
        } else {
          current.text += "\n\n" + piece;
          current.pageTo = section.page;
        }
      }
    }
  }
  if (current !== null) chunks.push(current);
  return chunks;
}

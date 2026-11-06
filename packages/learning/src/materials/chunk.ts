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

/**
 * Groups paragraphs into chunks of about `targetChars`. A paragraph longer than `maxChars` is split at sentence
 * boundaries (and, for a sentence with none, at spaces). Returns at most `maxChunks` chunks.
 */
export function chunkText(text: string, limits: { targetChars: number; maxChars: number; maxChunks: number } = CHUNK_LIMITS): string[] {
  const pieces: string[] = [];
  for (const paragraph of text.split(/\n\s*\n/).map((p) => p.trim()).filter((p) => p !== "")) {
    if (paragraph.length <= limits.maxChars) {
      pieces.push(paragraph);
      continue;
    }
    for (const sentence of sentences(paragraph)) pieces.push(...(sentence.length <= limits.maxChars ? [sentence] : hardSplit(sentence, limits.maxChars)));
  }
  const chunks: string[] = [];
  let current = "";
  for (const piece of pieces) {
    const joined = current === "" ? piece : `${current}\n\n${piece}`;
    if (current !== "" && joined.length > limits.targetChars) {
      chunks.push(current);
      current = piece;
    } else {
      current = joined;
    }
  }
  if (current !== "") chunks.push(current);
  return chunks.slice(0, limits.maxChunks);
}

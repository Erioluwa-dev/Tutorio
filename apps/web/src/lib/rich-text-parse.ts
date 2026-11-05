export type RichTextBlock = { kind: "code"; code: string } | { kind: "paragraph"; text: string };

/** Splits plain text into fenced code blocks and paragraphs; shared by RichText and the read-aloud helper. */
export function parseRichText(text: string): RichTextBlock[] {
  const parts = text.split(/^```[^\n]*\n([\s\S]*?)^```[ \t]*$/m);
  const blocks: RichTextBlock[] = [];
  parts.forEach((part, index) => {
    if (index % 2 === 1) {
      blocks.push({ kind: "code", code: part.replace(/\n$/, "") });
      return;
    }
    for (const paragraph of part.split(/\n{2,}/)) {
      const trimmed = paragraph.trim();
      if (trimmed !== "") blocks.push({ kind: "paragraph", text: trimmed });
    }
  });
  return blocks;
}

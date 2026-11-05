import type { ReactNode } from "react";
import { parseRichText } from "@/lib/rich-text-parse";

/** Plain text with fenced code blocks; React escapes everything, so no HTML is ever injected. */
export function RichText({ text }: { text: string }) {
  const nodes: ReactNode[] = parseRichText(text).map((block, index) =>
    block.kind === "code" ? (
      <pre key={index} tabIndex={0}>
        <code>{block.code}</code>
      </pre>
    ) : (
      <p key={index} className="prose">
        {block.text}
      </p>
    ),
  );
  return <div>{nodes}</div>;
}

import type { ReactNode } from "react";

/** Plain text with fenced code blocks; React escapes everything, so no HTML is ever injected. */
export function RichText({ text }: { text: string }) {
  const parts = text.split(/^```[^\n]*\n([\s\S]*?)^```[ \t]*$/m);
  const nodes: ReactNode[] = [];
  parts.forEach((part, index) => {
    if (index % 2 === 1) {
      nodes.push(
        <pre key={index} tabIndex={0}>
          <code>{part.replace(/\n$/, "")}</code>
        </pre>,
      );
      return;
    }
    for (const [i, paragraph] of part.split(/\n{2,}/).entries()) {
      const trimmed = paragraph.trim();
      if (trimmed !== "") nodes.push(<p key={[index, i].join("-")} className="prose">{trimmed}</p>);
    }
  });
  return <div>{nodes}</div>;
}

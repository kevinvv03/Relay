import type { ReactNode } from "react";

export function MentionText({
  text,
  knownNames = [],
  onMentionClick,
}: {
  text: string;
  knownNames?: string[];
  onMentionClick?: (name: string) => void;
}) {
  const nodes: ReactNode[] = [];
  const escaped = knownNames
    .filter(Boolean)
    .sort((a, b) => b.length - a.length)
    .map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const pattern = escaped.length
    ? new RegExp(`(@(?:${escaped.join("|")})|@[\\w\\u4e00-\\u9fa5_-]+)`, "g")
    : /(@[\w\u4e00-\u9fa5_-]+)/g;

  let last = 0;
  let key = 0;
  for (const m of text.matchAll(pattern)) {
    const start = m.index ?? 0;
    // Ignore email-like occurrences like foo@bar.com
    if (start > 0 && /[\w.]/.test(text[start - 1] ?? "")) {
      continue;
    }
    if (start > last) nodes.push(text.slice(last, start));
    const token = m[0];
    const name = token.slice(1);
    nodes.push(
      onMentionClick ? (
        <button
          key={key++}
          type="button"
          className="mention-chip"
          onClick={() => onMentionClick(name)}
        >
          {token}
        </button>
      ) : (
        <span key={key++} className="mention-chip">
          {token}
        </span>
      ),
    );
    last = start + token.length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return <>{nodes}</>;
}

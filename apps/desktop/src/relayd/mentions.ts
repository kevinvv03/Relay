function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function parseMentions<T extends {id?: unknown; displayName?: unknown}>(content: string, members: T[]): T[] {
  let fence = "";
  content = content.split(/\r?\n/).filter(line => {
    if (/^\s*>/.test(line)) return false;
    const marker = line.match(/^\s*(\x60{3,}|~{3,})/)?.[1];
    if (marker && !fence) fence = marker;
    else if (marker?.startsWith(fence) && line.trim() === marker) fence = "";
    else return !fence;
    return false;
  }).join("\n").replace(/\x60[^\x60\n]*\x60/g, " ");
  const positions = new Map<T, number>();
  const ordered = [...members].sort(
    (a, b) => String(b.displayName ?? "").length - String(a.displayName ?? "").length,
  );
  const matched: T[] = [];
  const seen = new Set<string>();
  const occupied: Array<[number, number]> = [];
  for (const member of ordered) {
    const name = String(member.displayName ?? "");
    if (!name) continue;
    const re = new RegExp(`(?<!\\S)@${escapeRegExp(name)}(?=\\s|$|[，。,.!！?？:：;；])`, "g");
    for (const m of content.matchAll(re)) {
      const start = m.index ?? 0;
      const end = start + m[0].length;
      if (occupied.some(([s, e]) => !(end <= s || start >= e))) continue;
      occupied.push([start, end]);
      const id = String(member.id ?? "");
      if (!seen.has(id)) {
        seen.add(id);
        positions.set(member, start);
        matched.push(member);
      }
    }
  }
  return matched.sort((a, b) => positions.get(a)! - positions.get(b)!);
}

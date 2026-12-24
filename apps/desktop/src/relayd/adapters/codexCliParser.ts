import type { AgentRunEvent } from "./types.js";

/**
 * Pure parser for `codex exec --json` structured JSONL event lines.
 * Decouples protocol parsing from subprocess spawning so fixtures can be
 * replayed offline across Codex CLI version upgrades.
 */
export function parseCodexCliEventLine(line: string): AgentRunEvent[] {
  const trimmed = line.trim();
  if (!trimmed || !trimmed.startsWith("{")) return [];
  let obj: Record<string, unknown>;
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return [];
    obj = parsed as Record<string, unknown>;
  } catch {
    return [];
  }

  const events: AgentRunEvent[] = [];
  const type = String(obj.type ?? "");

  if (type === "thread.started" && typeof obj.thread_id === "string" && obj.thread_id) {
    events.push({ type: "session", sessionId: obj.thread_id });
    return events;
  }

  if (type === "item.completed" || type === "item.updated") {
    const item = obj.item as Record<string, unknown> | undefined;
    if (item && typeof item === "object") {
      const itemType = String(item.type ?? "");
      if (
        (itemType === "agent_message" || itemType === "message") &&
        typeof item.text === "string" &&
        item.text
      ) {
        events.push({
          type: type === "item.completed" ? "message" : "delta",
          text: item.text,
        });
      }
    }
    return events;
  }

  if (type === "error" || type === "turn.failed") {
    const err = obj.error as { message?: unknown } | undefined;
    const msg =
      typeof obj.message === "string"
        ? obj.message
        : typeof err?.message === "string"
          ? err.message
          : "";
    if (msg) events.push({ type: "error", message: msg });
  }

  return events;
}

export class CodexCliStreamState {
  sessionId = "";
  lastMessage = "";
  lastError = "";
  private buffer = "";

  pushChunk(chunk: string): AgentRunEvent[] {
    this.buffer += chunk;
    const out: AgentRunEvent[] = [];
    let nl = this.buffer.indexOf("\n");
    while (nl >= 0) {
      const line = this.buffer.slice(0, nl);
      this.buffer = this.buffer.slice(nl + 1);
      nl = this.buffer.indexOf("\n");
      for (const ev of parseCodexCliEventLine(line)) {
        this.applyEvent(ev);
        out.push(ev);
      }
    }
    return out;
  }

  flush(): AgentRunEvent[] {
    if (!this.buffer.trim()) return [];
    const remaining = this.buffer;
    this.buffer = "";
    const out = parseCodexCliEventLine(remaining);
    for (const ev of out) this.applyEvent(ev);
    return out;
  }

  private applyEvent(ev: AgentRunEvent): void {
    if (ev.type === "session") this.sessionId = ev.sessionId;
    else if (ev.type === "message" || ev.type === "delta") this.lastMessage = ev.text;
    else if (ev.type === "error") this.lastError = ev.message;
  }
}

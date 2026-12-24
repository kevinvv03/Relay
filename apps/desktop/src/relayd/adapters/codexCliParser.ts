import type { AgentRunEvent } from "./types.js";

const KNOWN_TOP_TYPES = new Set([
  "thread.started",
  "turn.started",
  "turn.completed",
  "turn.failed",
  "item.started",
  "item.updated",
  "item.completed",
  "error",
]);

const KNOWN_ITEM_TYPES = new Set([
  "agent_message",
  "message",
  "reasoning",
  "command_execution",
  "file_change",
  "mcp_tool_call",
  "web_search",
  "todo_list",
  "error",
]);

/**
 * Pure parser for `codex exec --json` structured JSONL event lines.
 * Decouples protocol parsing from subprocess spawning so fixtures can be
 * replayed offline across Codex CLI version upgrades.
 * Also records unknown event/item type names (never content) for drift detection.
 */
export function parseCodexCliEventLine(
  line: string,
  unknownSink?: Set<string>,
): AgentRunEvent[] {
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

  if (type && !KNOWN_TOP_TYPES.has(type)) {
    unknownSink?.add(`event:${type.slice(0, 48)}`);
  }

  if (type === "thread.started" && typeof obj.thread_id === "string" && obj.thread_id) {
    events.push({ type: "session", sessionId: obj.thread_id });
    return events;
  }

  if (type === "item.completed" || type === "item.updated") {
    const item = obj.item as Record<string, unknown> | undefined;
    if (item && typeof item === "object") {
      const itemType = String(item.type ?? "");
      if (itemType && !KNOWN_ITEM_TYPES.has(itemType)) {
        unknownSink?.add(`item:${itemType.slice(0, 48)}`);
      }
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
  readonly unknownTypes = new Set<string>();
  private buffer = "";

  pushChunk(chunk: string): AgentRunEvent[] {
    this.buffer += chunk;
    const out: AgentRunEvent[] = [];
    let nl = this.buffer.indexOf("\n");
    while (nl >= 0) {
      const line = this.buffer.slice(0, nl);
      this.buffer = this.buffer.slice(nl + 1);
      nl = this.buffer.indexOf("\n");
      for (const ev of parseCodexCliEventLine(line, this.unknownTypes)) {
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
    const out = parseCodexCliEventLine(remaining, this.unknownTypes);
    for (const ev of out) this.applyEvent(ev);
    return out;
  }

  get unknownEventTypes(): string[] {
    return Array.from(this.unknownTypes);
  }

  private applyEvent(ev: AgentRunEvent): void {
    if (ev.type === "session") this.sessionId = ev.sessionId;
    else if (ev.type === "message" || ev.type === "delta") this.lastMessage = ev.text;
    else if (ev.type === "error") this.lastError = ev.message;
  }
}

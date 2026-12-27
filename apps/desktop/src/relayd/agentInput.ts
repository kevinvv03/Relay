import { assertOpen, type ConversationKind } from "./conversationStore.js";
import { openDatabase, validText, type Data } from "./db.js";

type InputMessage = {
  role: "system" | "developer" | "user" | "assistant" | "schema";
  content: string;
  imageCount?: number;
};

type CallInput = { model?: string; resumed?: boolean; messages: InputMessage[] };
export type InputRecorder = (input: CallInput) => void;

type StoredInput = {
  agentKind: string;
  model: string;
  resumed: boolean;
  redacted: boolean;
  messages: Required<InputMessage>[];
};

// Allow an environment prefix (OPENAI_API_KEY) and quoted JSON, including
// JSON strings wrapped inside a second payload during a handoff.
const secretKey = /\b(?:[\w-]{1,64}[-_])?(?:api[-_ ]?key|access[-_]?key|private[-_]?key|(?:access|auth|refresh|id)?[-_]?token|(?:client[-_]?)?secret|password|passwd|authorization|cookie)\\?["']?\s*[:=]\s*/;
const secretValue = /\\"[^"\r\n]*\\"|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s,"';&{}]+/;
const assignment = new RegExp("(" + secretKey.source + ")(?:" + secretValue.source + ")", "gi");

// Do not use log summaries here: the rest of the prompt must survive verbatim.
export function maskAgentInput(text: string): string {
  if (text.includes("\0")) return "[REDACTED]";
  return text
    .replace(/-----BEGIN (?:[\w-]+ )*PRIVATE KEY-----[\s\S]*?(?:-----END (?:[\w-]+ )*PRIVATE KEY-----|$)/gi, "[REDACTED]")
    .replace(/\bdata:(?:image\/[^,\s]+|[^,\s]*;base64),[^\s"'<>)]+/gi, "[REDACTED]")
    .replace(/^([ \t]*(?:authorization|proxy-authorization|cookie|set-cookie)[ \t]*:[ \t]*)[^\r\n]+/gim, "$1[REDACTED]")
    .replace(/(\b(?:Bearer|Authorization\s*[:=]\s*(?:Basic|token))\s+)[\w.~+/=-]+/gi, "$1[REDACTED]")
    .replace(/\b(?:(?:sk-|gh[pousr]_|github_pat_|glpat-|xox[baprs]-)[\w-]+|AIza[\w-]{16,}|(?:AKIA|ASIA)[A-Z0-9]{16})\b/gi, "[REDACTED]")
    .replace(/(\bhttps?:\/\/)[^/\s@]+@/gi, "$1[REDACTED]@")
    .replace(/([?&]key=)[^&\s"'#]+/gi, "$1[REDACTED]")
    .replace(assignment, "$1[REDACTED]");
}

// Project fields explicitly both on capture and on read. An adapter can pass
// objects with additional fields, including attachments or native session IDs.
function snapshot(agentKind: string, input: CallInput): StoredInput | null {
  if (typeof agentKind !== "string" || typeof (input.model ?? "") !== "string" ||
      !Array.isArray(input.messages) || !input.messages.length) return null;
  let redacted = false;
  function clean(text: string) {
    const result = maskAgentInput(text);
    if (result !== text) redacted = true;
    return result;
  }
  const messages: Required<InputMessage>[] = [];
  for (const {role, content, imageCount = 0} of input.messages) {
    if (!["system", "developer", "user", "assistant", "schema"].includes(role) ||
        typeof content !== "string" || !Number.isSafeInteger(imageCount) || imageCount < 0) return null;
    messages.push({role, content:clean(content), imageCount});
  }
  return {agentKind:clean(agentKind), model:clean(input.model ?? ""), resumed:input.resumed === true, redacted, messages};
}

// Only messages with an existing owner and an Agent sender can carry inputs.
const sources = {
  group: `SELECT m.id, m.group_id AS owner_id, m.created_at FROM group_messages m
          JOIN groups g ON g.id=m.group_id WHERE m.sender_kind='agent'`,
  direct: `SELECT m.id, m.thread_id AS owner_id, m.created_at FROM direct_messages m
           JOIN direct_threads t ON t.id=m.thread_id WHERE m.role='assistant'`,
};

export function inputRecorder(
  dataDir: string, kind: ConversationKind, messageId: string, agentKind: string,
): InputRecorder {
  try {
    const db = openDatabase(dataDir);
    const source = sources[kind];
    const original = db.prepare(`SELECT * FROM (${source}) WHERE id=?`).get(messageId);
    if (!original) return () => undefined;
    return input => {
      try {
        const payload = snapshot(agentKind, input);
        if (!payload) return;
        // Recheck in the write statement: a late retry must not recreate the
        // input of a deleted message or follow its ID to a different owner.
        db.prepare(`INSERT OR REPLACE INTO agent_inputs (kind, owner_id, message_id, payload)
          SELECT ?, owner_id, id, ? FROM (${source}) WHERE id=? AND owner_id=? AND created_at=?`)
          .run(kind, JSON.stringify(payload), messageId, original.owner_id, original.created_at);
      } catch {
        // Recording must not fail a turn or log any of its contents.
      }
    };
  } catch {
    return () => undefined;
  }
}

export function readAgentInput(dataDir: string, params: Data): { input: StoredInput | null } {
  const {kind} = params;
  if (kind !== "group" && kind !== "direct") throw Error("请选择会话");
  const owner = validText(params.ownerId, 128);
  const message = validText(params.messageId, 128);
  assertOpen(dataDir, kind, owner);
  const row = openDatabase(dataDir).prepare(`SELECT i.payload FROM agent_inputs i
    JOIN (${sources[kind]}) m ON m.owner_id=i.owner_id AND m.id=i.message_id
    WHERE i.kind=? AND i.owner_id=? AND i.message_id=?`).get(kind, owner, message);
  if (typeof row?.payload !== "string") return {input:null};
  try {
    const raw: StoredInput = JSON.parse(row.payload);
    const input = snapshot(raw.agentKind, raw);
    if (input && raw.redacted === true) input.redacted = true;
    return {input};
  } catch {
    return {input:null};
  }
}

import { assertOpen } from "./conversationStore.js";
import { activeDirect } from "./turnRevision.js";
import { validText, withDb, type Data } from "./db.js";
import { publicText } from "./remoteRpcPolicy.js";

// Keep the desktop-only direct.* dispatcher (prompts, attachments, agent
// configuration and host actions) out of both remote transports.
export function directSummaries(dir: string) {
  return withDb(dir, db => db.prepare(`
    SELECT t.id, t.title, t.pinned, a.name AS agentName,
      (SELECT COUNT(*) FROM turn_revisions r WHERE r.kind='direct' AND r.owner_id=t.id AND r.message_id=r.user_id) AS historyRevision
      FROM direct_threads t LEFT JOIN agent_connections a ON a.id=t.agent_id
      WHERE NOT EXISTS (SELECT 1 FROM conversation_archives WHERE kind='direct' AND owner=t.id)
      ORDER BY t.pinned DESC, COALESCE(NULLIF(t.last_message_at,''),t.created_at) DESC
  `).all().map(row => ({
    id: row.id, title: publicText(row.title), pinned: Boolean(row.pinned),
    agentName: publicText(row.agentName ?? ""),
    ...(row.historyRevision ? {historyRevision:row.historyRevision} : {}),
  })));
}

export function readDirectHistory(dir: string, params: Data) {
  const threadId = validText(params.threadId, 128);
  const before = typeof params.before === "number" && Number.isSafeInteger(params.before)
    ? params.before : Number.MAX_SAFE_INTEGER;
  assertOpen(dir, "direct", threadId);
  return withDb(dir, db => {
    if (!db.prepare("SELECT 1 FROM direct_threads WHERE id=?").get(threadId))
      throw Error("私聊会话不存在");
    // Leave space for the encrypted envelope inside the 256 KiB frame limit.
    let remaining = 160 * 1024;
    const messages: Data[] = [];
    const rows = db.prepare(`
      SELECT rowid AS cursor, id, role, status, created_at AS createdAt,
             substr(content,1,24001) AS content FROM direct_messages
      WHERE thread_id=? AND rowid<? AND role IN ('user','assistant') AND ${activeDirect}
      ORDER BY rowid DESC LIMIT 61
    `).iterate(threadId, before);
    let hasOlder = false;
    for (const row of rows) {
      const content = String(publicText(row.content));
      const message = {
        cursor: row.cursor, id: row.id, role: row.role, status: row.status, createdAt: row.createdAt,
        content: content.length > 24000 ? content.slice(0,24000) + "…（完整内容请在电脑查看）" : content,
      };
      remaining -= Buffer.byteLength(JSON.stringify(message)) + 1;
      if (remaining < 0 || messages.length === 60) {
        hasOlder = true;
        break;
      }
      messages.push(message);
    }
    return {messages: messages.reverse(), hasOlder};
  });
}

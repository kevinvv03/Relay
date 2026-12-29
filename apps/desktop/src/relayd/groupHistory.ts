import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { ChatTurnMessage } from "./transports/httpSse.js";

const RECENT_BYTES = 16 * 1024;
const EXCERPT_BYTES = 8 * 1024;
const size = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

type Reply = { member: string; text: string };
type Round = { at: string; request: string; replies: Reply[]; 限制原文摘录?: string[] };

// A shared scope cannot match a personal one, even for an identical request.
// Changing the order of mentions changes routing, not who can see the reply.
export function rosterKey(ids: string[]) {
  return createHash("sha256").update(JSON.stringify([...ids].sort())).digest("hex");
}

// Bound both ends on encoded character boundaries. Never summarize an
// excerpt of an excerpt: each request reads the eligible originals again.
function ends(text: string, bytes: number) {
  if (size(text) <= bytes) return text;
  const marker = "…（中间已省略）…";
  let remaining = bytes - size(marker);
  const half = Math.floor(remaining / 2);
  let prefix = "", suffix = "";
  for (const ch of text) {
    const n = size(ch) - 2;
    if (remaining - n < half) break;
    prefix += ch;
    remaining -= n;
  }
  for (let i = text.length; i > 0;) {
    let start = i - 1;
    if (start && /[\uDC00-\uDFFF]/u.test(text[start]) && /[\uD800-\uDBFF]/u.test(text[start-1])) start--;
    const ch = text.slice(start, i);
    remaining -= size(ch) - 2;
    if (remaining < 0) break;
    suffix = ch + suffix;
    i = start;
  }
  return prefix + marker + suffix;
}

function compress(round: Round): Round {
  const perReply = Math.max(96, Math.floor(1024 / round.replies.length));
  // Extract whole requirement clauses before abridging. This is a hint,
  // never a replacement for a pinned constraint or the original message.
  // A dot in a path or version must not cut off the object of a constraint.
  const clauses = round.request.split(/(?<=[。！？\n])|(?<=[.!?])(?=\s|$)/u);
  const limits = clauses.filter(c=>/(?:必须|不要|不得|禁止|切勿|务必|仅限|保留|验收|不允许|\b(?:must|never|do not|required|only)\b)/iu.test(c));
  const kept:string[] = [];
  for (const clause of limits) if (size([...kept,clause])<=768) kept.push(clause);
  return {
    at: round.at,
    ...(size(round.request)>1024 && kept.length ? {限制原文摘录:kept} : {}),
    request: ends(round.request, 1024),
    replies: round.replies.map(({member, text}) => ({member, text: ends(text, perReply)})),
  };
}

// These are budgets for the JSON history arrays, not a provider's token
// window. Current request, permissions and explicitly pinned constraints
// never compete with past turns. No inferred summary is kept in SQLite.
export function historyWindow(
  db: DatabaseSync, groupId: string, scope: string, memberId: string, sharedRoster?: string,
) {
  const recent: Round[] = [], compact: Round[] = [], pairs: ChatTurnMessage[] = [];
  // Removing a group_history row revokes replay. Scope alone does not identify
  // the participant of a personal turn, so check its sender before counting.
  const eligible = `FROM group_history h JOIN group_runs r ON r.id=h.run_id
    WHERE r.group_id=? AND h.scope=? AND r.mode='chat' AND r.state='accepted'
      AND EXISTS (SELECT 1 FROM group_messages m WHERE m.run_id=r.id AND m.group_id=r.group_id
        AND m.status='succeeded' AND m.sender_kind='agent' AND m.member_id=?)`;
  const args = [groupId, scope, memberId];
  const total = Number(db.prepare("SELECT COUNT(*) AS n " + eligible).get(...args)?.n);
  const rows = db.prepare("SELECT r.id,r.requirement,r.created_at " + eligible + " ORDER BY r.rowid DESC").iterate(...args);
  const answers = db.prepare(`SELECT member_id, member_name, content FROM group_messages
    WHERE group_id=? AND run_id=? AND sender_kind='agent' AND status='succeeded' ORDER BY rowid`);
  let fullCount = 0, recentBytes = 2, compactBytes = 2;
  for (const row of rows) {
    const messages = answers.all(groupId, String(row.id));
    const ids = messages.map(m => String(m.member_id));
    if (sharedRoster ? rosterKey(ids) !== sharedRoster : ids.length !== 1 || ids[0] !== memberId) continue;
    const round = {
      at: String(row.created_at), request: String(row.requirement),
      replies: messages.map(m => ({member:String(m.member_name), text:String(m.content)})),
    };
    const pair: ChatTurnMessage[] = [
      {role:"user",content:round.request}, {role:"assistant",content:round.replies[0].text},
    ];
    const bytes = (sharedRoster ? size(round) : size(pair) - 2) + (fullCount ? 1 : 0);
    if (!compact.length && recentBytes + bytes <= RECENT_BYTES) {
      if (sharedRoster) recent.unshift(round);
      else pairs.unshift(...pair);
      recentBytes += bytes;
      fullCount++;
      continue;
    }
    const excerpt = compress(round);
    compactBytes += size(excerpt) + (compact.length ? 1 : 0);
    if (compactBytes > EXCERPT_BYTES) break;
    compact.unshift(excerpt);
  }
  const materials = {
    ...(total > fullCount ? {
      历史范围: {完整轮数:fullCount, 摘录轮数:compact.length, 未带入轮数:total-fullCount-compact.length,
        提示:"摘录仅保留部分原话。缺失内容不可推断，必要时请用户补充。"},
    } : {}),
    ...(compact.length ? {较早对话摘录: compact} : {}),
    ...(recent.length ? {同一批成员近期对话: recent} : {}),
  };
  return {pairs, materials};
}

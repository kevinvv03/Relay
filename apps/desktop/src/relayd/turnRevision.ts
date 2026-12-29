import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { assertIdle, assertOpen, type Owner } from "./conversationStore.js";
import { nowIso, validText, withDb, type Data } from "./db.js";

// Keep the source messages, host inputs and audit records intact. A revision
// hides replies and replaces the user bubble with a link to the original turn.
export const visibleGroup = `NOT EXISTS (SELECT 1 FROM turn_revisions t
  WHERE t.kind='group' AND t.message_id=group_messages.id AND t.user_id<>t.message_id)`;
export const selectedDirect = `NOT EXISTS (SELECT 1 FROM direct_alternates a
  WHERE a.message_id=direct_messages.id)`;
export const visibleDirect = `${selectedDirect} AND NOT EXISTS (SELECT 1 FROM turn_revisions t
  WHERE t.kind='direct' AND t.message_id=direct_messages.id AND t.user_id<>t.message_id)`;
export const activeDirect = `${selectedDirect} AND NOT EXISTS (SELECT 1 FROM turn_revisions t
  WHERE t.kind='direct' AND t.message_id=direct_messages.id)`;

export function marker(action:string) {
  return { revisionAction:action, content:action === "withdraw" ? "已撤回一轮对话" : "已编辑并重新发送" };
}

function latest(db:DatabaseSync, {kind,id}:Owner) {
  const group = kind === "group";
  const table = group ? "group_messages" : "direct_messages";
  const key = group ? "group_id" : "thread_id";
  const user = db.prepare(`SELECT id, rowid AS cursor, content, updated_at, images_json!='[]' AS media
    FROM ${table} WHERE ${key}=? AND ${group ? "sender_kind" : "role"}='user'
    ORDER BY rowid DESC LIMIT 1`).get(id);
  if (!user || db.prepare("SELECT 1 FROM turn_revisions WHERE kind=? AND message_id=?").get(kind,user.id))
    return;
  const rows = db.prepare(`SELECT id, status, updated_at, ${group ? "mode,run_id,local_note" : "role"}
    FROM ${table} WHERE ${key}=? AND rowid>=? ${group ? "" : "AND " + selectedDirect} ORDER BY rowid`).all(id,user.cursor);
  if (rows[0]?.status !== "sent" || rows.some(row => row.status === "running")) return;

  let runId = "";
  let editable = !user.media;
  let fresh = false;
  let binding: unknown;
  if (group) {
    if (rows.some(row => row.mode !== "chat")) return;
    const note = rows.length === 1 && rows[0].local_note;
    let epoch:unknown, state:unknown;
    if (note) {
      editable &&= note === 1;
    } else {
      const run = db.prepare(`SELECT r.id,r.state,r.control_epoch,json_extract(c.payload,'$.turnSource.user') AS source,
          json_extract(c.payload,'$.turnSource.plain') AS plain,json_extract(c.payload,'$.context.fresh') AS fresh,
          json_extract(c.payload,'$.context.personal') AS personal, r.requirement,
          EXISTS(SELECT 1 FROM group_history WHERE run_id=r.id) AS history
        FROM group_runs r JOIN run_checkpoints c ON c.run_id=r.id WHERE r.group_id=? AND r.mode='chat'
        ORDER BY r.rowid DESC LIMIT 1`).get(id);
      // Legacy user rows do not carry run_id. Never infer ownership from text
      // alone, or absorb a reply that belongs to another run.
      if (!run || !["accepted","stopped","failed"].includes(String(run.state)) ||
          rows.slice(1).some(row => row.run_id !== run.id)) return;
      const plainLegacy = rows[1]?.run_id === run.id && run.history && run.personal && run.requirement === user.content;
      if (run.source ? run.source !== user.id : !plainLegacy) return;
      runId = String(run.id);
      editable &&= Boolean(run.source ? run.plain : plainLegacy);
      fresh = Boolean(run.fresh);
      epoch = run.control_epoch;
      state = run.state;
    }
    const members = db.prepare(`SELECT g.revision,m.id,m.agent_id,m.session_id,a.endpoint,a.model
      FROM groups g JOIN group_members m ON m.group_id=g.id LEFT JOIN agent_connections a ON a.id=m.agent_id
      WHERE g.id=? ORDER BY m.id`).all(id);
    binding = [members,runId,epoch,state,editable,fresh];
  } else {
    if (rows.length > 2 || (rows[1] && rows[1].role !== "assistant")) return;
    binding = db.prepare(`SELECT t.updated_at,t.agent_id,t.model,a.kind,a.endpoint,a.model AS agent_model,b.session
      FROM direct_threads t LEFT JOIN agent_connections a ON a.id=t.agent_id
      LEFT JOIN direct_bindings b ON b.id=t.id WHERE t.id=?`).get(id);
  }
  const version = createHash("sha256").update(JSON.stringify([kind,id,user,rows,binding])).digest("hex");
  return { rows, runId, fresh, preview:{messageId:String(user.id), editable, version, fresh} };
}

export function revisionPreview(db:DatabaseSync, owner:Owner) {
  return latest(db,owner)?.preview;
}

// Called inside the same transaction as replacement validation and insertion.
// Dispatch follows commit. A stale dialog cannot edit a newly appended turn.
export function revise(db:DatabaseSync, owner:Owner, params:Data) {
  if (params._desktop !== true || typeof params._remoteWrite === "boolean")
    throw Error("仅可在桌面端操作上一轮对话");
  assertIdle(db,owner);
  const turn = latest(db,owner);
  if (!turn || turn.preview.messageId !== params.messageId || turn.preview.version !== params.version)
    throw Error("对话或连接已更新，请重新选择最后一条消息");
  const {action} = params;
  if (action !== "withdraw" && action !== "edit") throw Error("不支持的对话操作");
  if (action === "edit" && (!turn.preview.editable ||
      ["images","body","deliveryId","desktopThread","mode"].some(field => params[field] !== undefined)))
    throw Error("此轮含特殊上下文或附件，请撤回后重新选择发送内容");
  const insert = db.prepare(`INSERT INTO turn_revisions
    (kind, owner_id, message_id, user_id, run_id, action, created_at) VALUES (?,?,?,?,?,?,?)`);
  const now = nowIso();
  for (const row of turn.rows)
    insert.run(owner.kind,owner.id,row.id,turn.preview.messageId,turn.runId,action,now);
  return turn;
}

export function originalTurn(dir:string, params:Data) {
  const {kind} = params;
  if (kind !== "group" && kind !== "direct") throw Error("请选择会话");
  const id = validText(params.ownerId,128);
  const user = validText(params.messageId,128);
  assertOpen(dir,kind,id);
  const group = kind === "group";
  return withDb(dir,db=>{
    const messages = db.prepare(`SELECT m.id, m.content, m.error, m.status,
        ${group ? "m.sender_kind" : "m.role"} AS role, ${group ? "m.member_name" : "''"} AS name,
        json_array_length(m.images_json) AS imageCount
      FROM turn_revisions t JOIN ${group ? "group_messages" : "direct_messages"} m
        ON m.id=t.message_id AND m.${group ? "group_id" : "thread_id"}=t.owner_id
      WHERE t.kind=? AND t.owner_id=? AND t.user_id=? ORDER BY m.rowid`).all(kind,id,user);
    if (!messages.length) throw Error("原始记录已不存在");
    return {messages};
  });
}

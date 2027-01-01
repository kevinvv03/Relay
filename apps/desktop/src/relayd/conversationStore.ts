import type { DatabaseSync } from "node:sqlite";
import { withDb } from "./db.js";
import { assertQuestionsIdle } from "./work/questionResources.js";

export type ConversationKind = "group" | "direct";
export type Owner = {kind: ConversationKind; id: string};
const locks = new Set<string>();
const nativeLocks = new Set<string>();
export function assertBindable(session:string) {
  if (nativeLocks.has(session)) throw Error("Agent 会话正在同步，暂时无法绑定");
}
export function lockThreads(threads:string[]) {
  threads.forEach(assertBindable);
  threads.forEach(thread=>nativeLocks.add(thread));
  return () => threads.forEach(thread=>nativeLocks.delete(thread));
}
const key = (dir: string, owner: Owner) => JSON.stringify([dir,owner.kind,owner.id]);

export function assertOpen(dir:string, kind:ConversationKind, id:string) {
  if (locks.has(key(dir, {kind,id}))) throw Error("正在处理该会话，请稍后再试");
  if (withDb(dir,db=>db.prepare("SELECT 1 FROM conversation_archives WHERE kind=? AND owner=?").get(kind,id)))
    throw Error("会话已归档，请先恢复");
}

export function lockConversation(dir:string, owner:Owner) {
  const token = key(dir,owner);
  if (locks.has(token)) throw Error("正在处理该会话，请稍后再试");
  locks.add(token);
  return () => locks.delete(token);
}

export function forgetOwner(db:DatabaseSync, kind:ConversationKind, id:string) {
  db.prepare("DELETE FROM codex_session_owners WHERE kind=? AND owner=?").run(kind,id);
  db.prepare("DELETE FROM conversation_archives WHERE kind=? AND owner=?").run(kind,id);
}

// A binding alone can point at a user-owned thread. Only a successful new
// thread callback may create an ownership record, never resume or manual bind.
export function recordCreatedThread(db:DatabaseSync, owner:Owner, member:string,
  agent:string, endpoint:string, workspace:string, thread:string) {
  db.prepare(`INSERT OR IGNORE INTO codex_session_owners
    (kind,owner,member,agent,endpoint,workspace,thread) VALUES (?,?,?,?,?,?,?)`)
    .run(owner.kind,owner.id,member,agent,endpoint,workspace || process.cwd(),thread);
}

export function assertIdle(db:DatabaseSync, {kind,id}:Owner) {
  if (kind === "direct") {
    if (db.prepare("SELECT 1 FROM direct_messages WHERE thread_id=? AND status='running'").get(id))
      throw Error("请等待当前回复完成");
    return;
  }
  assertQuestionsIdle(db,id);
  if (db.prepare(`SELECT 1 FROM group_runs WHERE group_id=?
      AND state IN ('running','paused','awaiting_accept')`).get(id))
    throw Error("请先结束或验收当前群聊任务");
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE name='workspace_writers'").get() &&
      db.prepare(`SELECT 1 FROM workspace_writers w JOIN group_runs r ON r.id=w.run_id
         WHERE r.group_id=?`).get(id)) throw Error("请先核对该群的写入任务");
}

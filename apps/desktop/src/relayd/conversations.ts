import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { join } from "node:path";
import { AGENT_MANIFESTS } from "./adapters/manifests.js";
import { isClaude, openClaudeDesktop } from "./nativeClaude.js";
import type { DatabaseSync } from "node:sqlite";
import { assertIdle, assertOpen, lockConversation, lockThreads, type Owner } from "./conversationStore.js";
import { nowIso, validText, withDb, withTx, type Data } from "./db.js";
import { clearDirectThread, removeDirectThread, updateDirectThread } from "./direct.js";
import { loadGroupFromDb, removeGroup } from "./groups.js";
import { CodexWsClient, resolveCodexSocket } from "./nativeCodex.js";

const methods = {archive:"thread/archive", restore:"thread/unarchive", delete:"thread/delete"};
type SyncAction = keyof typeof methods;
const verbs = {archive:"归档", restore:"恢复", delete:"删除"};
type Action = SyncAction | "rename" | "instructions" | "clear";
type Target = {thread:string; workspace:string; endpoint:string; name:string; member:string};
type Binding = {
  name:string; member:string; agent:string; kind:string; endpoint:string;
  session:string | null; binding_endpoint:string | null;
};

function isSyncAction(action: Action): action is SyncAction {
  return Object.hasOwn(methods, action);
}

function request(params:Data): Owner & {action:Action} {
  const {kind, action} = params;
  if (kind !== "direct" && kind !== "group") throw Error("请选择会话");
  if (action !== "rename" && action !== "delete" && action !== "archive" && action !== "restore" &&
      !(kind === "direct" && (action === "clear" || action === "instructions")))
    throw Error("会话操作无效");
  return {kind, action, id:validText(params.id,128).trim()};
}

function bindings(db:DatabaseSync, {kind,id}:Owner) {
  return db.prepare(kind === "group" ?
    `SELECT m.display_name AS name,m.id AS member,m.agent_id AS agent,a.kind,a.endpoint,
      m.session_id AS session,a.endpoint AS binding_endpoint
      FROM group_members m LEFT JOIN agent_connections a ON a.id=m.agent_id
      WHERE m.group_id=? ORDER BY m.sort_order,m.id` :
    `SELECT COALESCE(a.name,'原连接') AS name,'' AS member,t.agent_id AS agent,a.kind,a.endpoint,
      b.session,b.endpoint AS binding_endpoint
      FROM direct_threads t LEFT JOIN agent_connections a ON a.id=t.agent_id
      LEFT JOIN direct_bindings b ON b.id=t.id WHERE t.id=?`
  ).all(id) as Binding[];
}

// A native ID from the renderer is never an authority to mutate a thread.
// Check the original creator, current binding, scope and exclusive use.
function targetFor(db:DatabaseSync, {kind,id}:Owner, b:Binding, action:SyncAction): Target | string {
  if (!b.kind) return "连接已移除";
  if (b.kind === "openai_compat") return "API 对话由 Relay 管理";
  if (b.kind !== "codex_desktop") {
    // A resumable binding only grants permission to send to that session.
    const host = Object.hasOwn(AGENT_MANIFESTS, b.kind)
      ? AGENT_MANIFESTS[b.kind as keyof typeof AGENT_MANIFESTS].label : "此客户端";
    const binding = !b.session ? "未绑定会话" :
      b.binding_endpoint !== b.endpoint ? "连接地址已变更" : "已绑定会话";
    return host + " · " + binding + "，Relay 暂不支持同步" + verbs[action];
  }
  if (!b.session) return "Codex · 未绑定持久会话";
  if (b.binding_endpoint !== b.endpoint) return "Codex · 连接地址已变更";
  const original = db.prepare(`SELECT state,workspace FROM codex_session_owners
    WHERE thread=? AND kind=? AND owner=? AND member=? AND agent=? AND endpoint=?`)
    .get(b.session,kind,id,b.member,b.agent,b.endpoint);
  if (!original) return "Codex · 外部绑定或无法核实创建来源";
  if (original.state === "deleted") return "已在 Codex 删除";
  if (action === "archive" && original.state === "archived") return "已在 Codex 归档";
  if (action === "restore" && original.state !== "archived") return "Codex · 此前仅在 Relay 归档";
  const count = db.prepare(`SELECT (SELECT COUNT(*) FROM group_members WHERE session_id=?) +
    (SELECT COUNT(*) FROM direct_bindings WHERE session=?) AS n`).get(b.session,b.session);
  if (count?.n !== 1) return "Codex · 多个会话正在共用";
  return {thread:b.session, name:b.name, endpoint:b.endpoint, workspace:String(original.workspace), member:b.member};
}

function plan(db:DatabaseSync, spec:ReturnType<typeof request>) {
  const {kind, id, action} = spec;
  const row = db.prepare(kind === "group" ?
    `SELECT name AS title,revision,workspace_path FROM groups WHERE id=?` :
    `SELECT title,updated_at,system_prompt,model FROM direct_threads WHERE id=?`
  ).get(id);
  if (!row) throw Error("会话已不存在");
  const archived = db.prepare("SELECT archived_at FROM conversation_archives WHERE kind=? AND owner=?").get(kind,id);
  if (archived && action !== "restore" && action !== "delete") throw Error("请先恢复会话");
  if (!archived && action === "restore") throw Error("会话不在归档列表");
  if (kind !== "group" || action !== "rename") assertIdle(db,spec);
  const history = db.prepare(kind === "group" ?
    "SELECT COUNT(*),MAX(rowid),MAX(updated_at) FROM group_messages WHERE group_id=?" :
    "SELECT COUNT(*),MAX(rowid),MAX(updated_at) FROM direct_messages WHERE thread_id=?"
  ).get(id);
  const links = bindings(db,spec);
  const targets:Target[] = [], excluded:string[] = [];
  if (isSyncAction(action)) {
    for (const b of links) {
      const target = targetFor(db,spec,b,action);
      if (typeof target === "string") excluded.push(b.name + " · " + target);
      else targets.push(target);
    }
  }
  const version = createHash("sha256").update(JSON.stringify(
    [spec,row,archived,history,links,targets,excluded]
  )).digest("hex");
  const preview = {title:String(row.title), version, eligible:targets.map(t=>t.name), excluded,
    ...(action === "instructions" ? {instructions:String(row.system_prompt)} : {})};
  return {preview, targets};
}

async function syncHost(target:Target, action:SyncAction, check:()=>void) {
  const socket = resolveCodexSocket(target.endpoint);
  if (!socket) throw Error("Codex 未连接");
  const client = await CodexWsClient.connect(socket,5000);
  try {
    const {thread} = await client.rpc("thread/read", {threadId:target.thread,includeTurns:false},5000);
    const t = thread as Data | undefined;
    if (t?.id !== target.thread || t.ephemeral !== false || !t.cwd ||
        realpathSync(String(t.cwd)) !== realpathSync(target.workspace))
      throw Error("Codex 会话或目录已变更");
    const status = (t.status as Data | undefined)?.type;
    if (status !== "idle" && status !== "notLoaded") throw Error("Codex 会话尚未空闲");
    check();
    await client.rpc(methods[action], {threadId:target.thread},10000);
  } finally {
    client.close();
  }
}

function updateLocal(dir:string, spec:ReturnType<typeof request>, value:unknown) {
  const {kind,id,action} = spec;
  withTx(dir,db=>{
    if (action === "archive") {
      db.prepare("INSERT INTO conversation_archives VALUES (?,?,?)").run(kind,id,nowIso());
    } else if (action === "delete" || action === "restore") {
      db.prepare("DELETE FROM conversation_archives WHERE kind=? AND owner=?").run(kind,id);
      if (action === "delete") {
        if (kind === "group") removeGroup(dir,{id});
        else removeDirectThread(dir,{id});
      } else {
        // A local-only restore must not resume a thread left archived at the host.
        const inactive = db.prepare(`SELECT thread,member FROM codex_session_owners
          WHERE kind=? AND owner=? AND state!='active'`).all(kind,id);
        for (const {thread,member} of inactive) {
          if (kind === "direct") db.prepare("DELETE FROM direct_bindings WHERE id=? AND session=?").run(id,thread);
          else db.prepare("UPDATE group_members SET session_id='' WHERE group_id=? AND id=? AND session_id=?")
            .run(id,member,thread);
          db.prepare("DELETE FROM codex_session_owners WHERE thread=?").run(thread);
        }
      }
    } else if (action === "rename") {
      const title = validText(value,kind === "group" ? 120 : 320).trim();
      if (kind === "group") db.prepare("UPDATE groups SET name=?,scope_revision=COALESCE(scope_revision,revision),revision=revision+1 WHERE id=?").run(title,id);
      else updateDirectThread(dir,{id,title});
    } else if (action === "instructions") {
      if (typeof value !== "string" || value.includes("\0") || value.length > 8000)
        throw Error("会话指令无效");
      updateDirectThread(dir,{id,systemPrompt:value});
    } else clearDirectThread(dir,{id});
  });
}

export async function conversationDispatch(dir:string, method:string, params:Data):Promise<Data> {
  if (method === "conversation.openClaude") {
    const { kind } = params;
    if (kind !== "direct" && kind !== "group") throw Error("请选择会话");
    const owner: Owner = { kind, id: validText(params.id, 128).trim() };
    const member = kind === "group" ? validText(params.member, 128) : "";
    assertOpen(dir, kind, owner.id);
    const release = lockConversation(dir, owner);
    try {
      const { endpoint, session, cwd } = withDb(dir, db => {
        assertIdle(db, owner);
        const b = bindings(db, owner).find(item => item.member === member);
        if (!b || !isClaude(b.kind) || !b.session || b.binding_endpoint !== b.endpoint)
          throw Error("请先完成一次 Claude 普通对话");
        let cwd = join(dir, "direct-sandbox", owner.id);
        if (kind === "group") {
          const group = loadGroupFromDb(db, owner.id);
          const role = (group.members as Data[]).find(m => m.id === member);
          cwd = role?.roleAccessMode === "workspace_write" && group.workspacePath
            ? String(group.workspacePath) : join(dir, "claude-sandbox");
        }
        return { endpoint: b.endpoint, session: b.session, cwd };
      });
      const result = await openClaudeDesktop(endpoint, session, cwd);
      // Desktop can now write to this session independently. Never resume it automatically.
      withTx(dir, db => {
        if (kind === "direct") db.prepare("DELETE FROM direct_bindings WHERE id=? AND session=?")
          .run(owner.id, session);
        else db.prepare("UPDATE group_members SET session_id='' WHERE group_id=? AND id=? AND session_id=?")
          .run(owner.id, member, session);
      });
      return result;
    } finally {
      release();
    }
  }
  if (method === "conversation.archived") {
    return {items:withDb(dir,db=>db.prepare(`SELECT c.kind, c.owner AS id, c.archived_at AS archivedAt,
      COALESCE(g.name,d.title) AS title FROM conversation_archives c
      LEFT JOIN groups g ON c.kind='group' AND c.owner=g.id
      LEFT JOIN direct_threads d ON c.kind='direct' AND c.owner=d.id
      WHERE g.id IS NOT NULL OR d.id IS NOT NULL ORDER BY c.archived_at DESC`).all())};
  }
  const spec = request(params);
  const current = () => withDb(dir,db=>plan(db,spec));
  if (method === "conversation.preview") return current().preview;
  if (method !== "conversation.change") throw Error("不支持的操作");
  const release = lockConversation(dir,spec);
  let unlockThreads: (()=>void) | undefined;
  try {
    const {preview,targets} = current();
    let expected = preview.version;
    if (params.version !== expected) throw Error("会话已变化，请重新确认");
    if (params.sync === true) {
      if (!targets.length || !isSyncAction(spec.action)) throw Error("没有可同步的会话");
      unlockThreads = lockThreads(targets.map(t=>t.thread));
      const start = Date.now();
      const done:string[] = [];
      const check = () => {
        if (current().preview.version !== expected) throw Error("会话已变化");
      };
      for (const target of targets) {
        try {
          if (Date.now() - start > 85000) throw Error("请分批重试");
          check();
          await syncHost(target,spec.action,check);
          done.push(target.name);
          check();
          withDb(dir,db=>db.prepare("UPDATE codex_session_owners SET state=? WHERE thread=?")
            .run(spec.action === "delete" ? "deleted" : spec.action === "archive" ? "archived" : "active",target.thread));
          expected = current().preview.version;
        } catch {
          const completed = done.length ? "已同步 " + done.join("、") + "。" : "";
          throw Error(completed + target.name + " 的同步未确认，请检查 Codex 连接、会话状态及版本。已保留 Relay 记录，可重新确认。");
        }
      }
    }
    // No await between unlocking and the local SQLite transaction.
    release();
    updateLocal(dir,spec,params.value);
    return {ok:true};
  } finally {
    unlockThreads?.();
    release();
  }
}

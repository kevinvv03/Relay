import { createHash, randomUUID } from "node:crypto";
import { existsSync, realpathSync, statSync } from "node:fs";
import { resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { assertBindable, assertIdle, assertOpen, forgetOwner, recordCreatedThread } from "./conversationStore.js";
import { isClaude } from "./nativeClaude.js";
import { iconForKind } from "./agents.js";
import { nowIso, validText, withDb, withTx, type Data } from "./db.js";
import {
  BUILTIN_ROLE_MAP,
  VALID_PROMPT_MODES,
  canonicalRoleId,
  roleExists,
} from "./roles.js";

interface ValidatedMember {
  id: string;
  displayName: string;
  role: string;
  agentId: string;
  kind: string;
  promptMode: string;
  promptText: string;
  sessionId: string;
  sortOrder: number;
}

function normalizeWorkspacePath(raw: unknown, members: ValidatedMember[]): string {
  const value = String(raw ?? "").trim();
  if (!value) return "";
  if (value.includes("\0")) {
    throw new Error("项目路径无效");
  }
  const resolved = resolve(value);
  if (!existsSync(resolved) || !statSync(resolved).isDirectory()) {
    throw new Error(`项目目录不存在：${value}`);
  }
  // Pin the directory chosen at group setup, even when the picker returned an alias.
  return members.some(m => m.kind === "antigravity_desktop") ? realpathSync.native(resolved) : resolved;
}

function validateMembers(db: DatabaseSync, rawMembers: unknown, groupId?: string): ValidatedMember[] {
  if (!Array.isArray(rawMembers) || rawMembers.length === 0) {
    throw new Error("请至少添加一名 AI 成员");
  }
  if (rawMembers.length > 12) {
    throw new Error("每个群聊最多支持 12 名 AI 成员");
  }
  const seen = new Set<string>();
  const validated: ValidatedMember[] = [];
  for (let idx = 0; idx < rawMembers.length; idx++) {
    const item = rawMembers[idx] as Data;
    if (!item || typeof item !== "object") {
      throw new Error("成员配置格式错误");
    }
    const displayName = validText(item.displayName, 64).trim();
    const key = displayName.toLowerCase();
    if (seen.has(key)) {
      throw new Error(`成员显示名重复：${displayName}`);
    }
    seen.add(key);

    const role = canonicalRoleId(String(item.role ?? ""));
    if (!role || !roleExists(db, role)) {
      throw new Error(`成员「${displayName}」缺少有效角色`);
    }
    const agentId = String(item.agentId ?? "").trim();
    if (!agentId) {
      throw new Error(`成员「${displayName}」未绑定 Agent 连接`);
    }
    const agentRow = db
      .prepare("SELECT id, kind FROM agent_connections WHERE id = ?")
      .get(agentId) as { id: string; kind: string } | undefined;
    if (!agentRow) {
      throw new Error(`成员「${displayName}」绑定的 Agent 不存在`);
    }
    let promptMode = String(item.promptMode ?? "").trim();
    if (promptMode === "inherit") promptMode = "";
    if (promptMode && promptMode !== "inherit_append" && !VALID_PROMPT_MODES.has(promptMode)) {
      throw new Error(`成员「${displayName}」的提示词模式无效`);
    }
    const rawPrompt = String(item.promptText ?? "");
    if (rawPrompt.includes("\0")) {
      throw new Error(`成员「${displayName}」的提示词包含无效字符`);
    }
    let promptText = rawPrompt.trim();
    if (Buffer.byteLength(promptText, "utf8") > 16000) {
      throw new Error(`成员「${displayName}」的提示词超过 16000 字节`);
    }
    if (promptMode && promptMode !== "default" && !promptText) {
      throw new Error(`成员「${displayName}」的自定义提示词不能为空`);
    }
    if (promptMode === "" || promptMode === "default") {
      promptText = "";
    }
    const id =
      String(item.id ?? "").trim() || randomUUID().replaceAll("-", "");
    // Only the adapter can start a Claude session. A group edit may retain an
    // existing binding, never supply a path, a foreign UUID or a detached ID.
    const sessionId = String(item.sessionId ?? "").trim();
    const binding = isClaude(agentRow.kind)
      ? db.prepare("SELECT session_id FROM group_members WHERE group_id=? AND id=? AND agent_id=?")
        .get(groupId ?? "", id, agentId)?.session_id
      : sessionId;
    assertBindable(sessionId);
    validated.push({
      id,
      displayName,
      role,
      agentId,
      kind: agentRow.kind,
      promptMode,
      promptText,
      sessionId: binding === sessionId ? sessionId : "",
      sortOrder: idx,
    });
  }
  return validated;
}

export function loadGroupFromDb(db: DatabaseSync, groupId: string): Data {
  const row = db
    .prepare(
      `SELECT id, name, workspace_path, description, revision, COALESCE(scope_revision,revision) AS scope_revision, pinned, created_at
       FROM groups WHERE id = ?`,
    )
    .get(groupId) as
    | {
        id: string;
        name: string;
        workspace_path: string;
        description: string;
        revision: number;
        scope_revision: number;
        pinned: number;
        created_at: string;
      }
    | undefined;
  if (!row) {
    throw new Error("找不到该群聊");
  }

  const cfgRows = db
    .prepare("SELECT role_id, prompt_mode FROM role_configs")
    .all() as Array<{ role_id: string; prompt_mode: string }>;
  const roleConfigs = new Map(cfgRows.map((c) => [c.role_id, c.prompt_mode]));

  const customRows = db
    .prepare(
      "SELECT id, name, access_mode, structured_verdict FROM custom_roles",
    )
    .all() as Array<{
    id: string;
    name: string;
    access_mode: string;
    structured_verdict: number;
  }>;
  const customMap = new Map(customRows.map((c) => [c.id, c]));

  const memberRows = db
    .prepare(
      `SELECT m.id, m.display_name, m.role, m.agent_id, m.sort_order, m.created_at,
              m.prompt_mode, m.prompt_text, m.session_id,
              a.name AS agent_name, a.kind AS agent_kind, a.endpoint AS agent_endpoint,
              a.model AS agent_model, a.status AS agent_status, a.detail AS agent_detail
       FROM group_members m
       LEFT JOIN agent_connections a ON a.id = m.agent_id
       WHERE m.group_id = ?
       ORDER BY m.sort_order ASC, m.created_at ASC`,
    )
    .all(groupId) as Array<{
    id: string;
    display_name: string;
    role: string;
    agent_id: string;
    sort_order: number;
    created_at: string;
    prompt_mode: string;
    prompt_text: string;
    session_id: string;
    agent_name: string | null;
    agent_kind: string | null;
    agent_endpoint: string | null;
    agent_model: string | null;
    agent_status: string | null;
    agent_detail: string | null;
  }>;

  const members = memberRows.map((r) => {
    const cid = canonicalRoleId(r.role);
    const builtin = BUILTIN_ROLE_MAP.get(cid);
    const custom = customMap.get(cid);
    return {
      id: r.id,
      displayName: r.display_name,
      role: cid,
      roleName: builtin?.name ?? custom?.name ?? r.role,
      roleSource: builtin ? "builtin" : custom ? "custom" : "builtin",
      roleAccessMode: builtin?.accessMode ?? custom?.access_mode ?? "read_only",
      rolePromptMode: builtin
        ? (roleConfigs.get(cid) ?? "default")
        : "override",
      promptMode: r.prompt_mode || "",
      promptText: r.prompt_text || "",
      sessionId: r.session_id || "",
      structuredVerdict: builtin
        ? builtin.structuredVerdict
        : Boolean(custom?.structured_verdict),
      agentId: r.agent_id,
      sortOrder: r.sort_order,
      createdAt: r.created_at,
      agentName: r.agent_name || "未找到连接",
      agentKind: r.agent_kind || "",
      agentEndpoint: r.agent_endpoint || "",
      agentIconDataUrl: r.agent_kind ? iconForKind(r.agent_kind) : "",
      agentModel: r.agent_model || "",
      agentStatus: r.agent_status || "unavailable",
      agentDetail: r.agent_detail || "",
    };
  });

  return {
    id: row.id,
    name: row.name,
    workspacePath: row.workspace_path,
    description: row.description,
    revision: row.revision,
    scopeRevision: row.scope_revision,
    pinned: Boolean(row.pinned),
    createdAt: row.created_at,
    members,
  };
}

export function listGroups(dataDir: string): Data[] {
  return withDb(dataDir, (db) => {
    const ids = db
      .prepare("SELECT id FROM groups g WHERE NOT EXISTS (SELECT 1 FROM conversation_archives WHERE kind='group' AND owner=g.id) ORDER BY pinned DESC, created_at DESC")
      .all() as Array<{ id: string }>;
    return ids.map((r) => loadGroupFromDb(db, r.id));
  });
}

export function setGroupPinned(dataDir: string, params: Data): Data {
  const groupId = validText(params.id, 128).trim();
  assertOpen(dataDir, "group", groupId);
  if (typeof params.pinned !== "boolean") {
    throw new Error("pinned 参数必须为布尔值");
  }
  const pinned = params.pinned ? 1 : 0;
  return withTx(dataDir, (db) => {
    const info = db
      .prepare("UPDATE groups SET pinned = ? WHERE id = ?")
      .run(pinned, groupId);
    if (info.changes === 0) throw new Error("找不到该群聊");
    return loadGroupFromDb(db, groupId);
  });
}

export function getGroup(dataDir: string, params: Data): Data {
  const groupId = validText(params.id, 128).trim();
  assertOpen(dataDir, "group", groupId);
  return withDb(dataDir, (db) => loadGroupFromDb(db, groupId));
}

// App server and ACP sessions must originate from this member's own turn.
// A create/edit request cannot import an arbitrary desktop conversation.
function managedByApp(db: DatabaseSync, agent: string): boolean {
  return !!db.prepare(`SELECT 1 FROM agent_connections WHERE id = ?
    AND kind IN ('deepseek_desktop','zcode_desktop')`).get(agent);
}

// Keep only a digest and the created ID. Replaying a lost acknowledgement
// must not recreate a deleted group or override a later edit.
function groupReceipt(db: DatabaseSync, params: Data, groupId: string) {
  if (params.commandId === undefined) return;
  const key = validText(params.commandId,128).trim();
  const members = Array.isArray(params.members) ? params.members.map(m=>[
    m?.id,m?.displayName,m?.role,m?.agentId,m?.promptMode,m?.promptText,m?.sessionId,
  ]) : null;
  const digest = createHash("sha256").update(JSON.stringify([
    params.name,params.description,params.workspacePath,members,
  ])).digest("hex");
  db.exec(`CREATE TABLE IF NOT EXISTS tw_group_commands (
    command_id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, group_id TEXT NOT NULL
  )`);
  const receipt = db.prepare("SELECT fingerprint,group_id FROM tw_group_commands WHERE command_id=?").get(key);
  if (receipt) {
    if (receipt.fingerprint !== digest) throw Error("建群请求内容已变化，请重新确认");
    return String(receipt.group_id);
  }
  db.prepare("INSERT INTO tw_group_commands VALUES (?,?,?)").run(key,digest,groupId);
}

export function createGroup(dataDir: string, params: Data): Data {
  const name = validText(params.name, 120).trim();
  const description = String(params.description ?? "").trim().slice(0, 500);
  const groupId = randomUUID().replaceAll("-", "");
  const now = nowIso();

  return withTx(dataDir, (db) => {
    const replay = groupReceipt(db,params,groupId);
    if (replay) {
      assertOpen(dataDir,"group",replay);
      return loadGroupFromDb(db,replay);
    }
    const members = validateMembers(db, params.members);
    const workspacePath = normalizeWorkspacePath(params.workspacePath, members);
    db.prepare(
      `INSERT INTO groups (id, name, workspace_path, description, revision, created_at)
       VALUES (?, ?, ?, ?, 1, ?)`,
    ).run(groupId, name, workspacePath, description, now);
    const stmt = db.prepare(
      `INSERT INTO group_members
       (id, group_id, display_name, role, agent_id, prompt_mode, prompt_text, session_id, sort_order, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const m of members) {
      stmt.run(
        m.id,
        groupId,
        m.displayName,
        m.role,
        m.agentId,
        m.promptMode,
        m.promptText,
        m.sessionId && managedByApp(db, m.agentId) ? "" : m.sessionId,
        m.sortOrder,
        now,
      );
    }
    return loadGroupFromDb(db, groupId);
  });
}

export function updateGroup(dataDir: string, params: Data): Data {
  const groupId = validText(params.id, 128).trim();
  assertOpen(dataDir, "group", groupId);
  const expectedRev = params.revision;
  const name = validText(params.name, 120).trim();
  const description = String(params.description ?? "").trim().slice(0, 500);
  const now = nowIso();

  return withTx(dataDir, (db) => {
    const row = db
      .prepare("SELECT revision, workspace_path FROM groups WHERE id = ?")
      .get(groupId) as { revision: number; workspace_path: string } | undefined;
    if (!row) {
      throw new Error("找不到该群聊");
    }
    if (expectedRev !== undefined && row.revision !== expectedRev) {
      throw new Error("群聊已更新，请刷新后重试");
    }
    const members = validateMembers(db, params.members, groupId);
    const workspacePath = normalizeWorkspacePath(params.workspacePath, members);
    const previous = loadGroupFromDb(db,groupId).members as Data[];
    const keys = ["id","agentId","displayName","role","promptMode","promptText","sessionId","sortOrder"] as const;
    if (workspacePath === row.workspace_path && members.length === previous.length &&
        members.every((member,i)=>keys.every(key=>member[key] === previous[i][key]))) {
      db.prepare(`UPDATE groups SET name=?,description=?,scope_revision=COALESCE(scope_revision,revision),
        revision=revision+1 WHERE id=?`).run(name,description,groupId);
      return loadGroupFromDb(db,groupId);
    }
    db.prepare(
      `UPDATE groups
       SET name = ?, workspace_path = ?, description = ?, scope_revision=NULL, revision = revision + 1
       WHERE id = ?`,
    ).run(name, workspacePath, description, groupId);
    for (const m of members) {
      const old = db.prepare("SELECT agent_id, role, session_id FROM group_members WHERE group_id=? AND id=?")
        .get(groupId, m.id) as {agent_id:string; role:string; session_id:string} | undefined;
      if (m.sessionId && old?.session_id !== m.sessionId && managedByApp(db, m.agentId)) m.sessionId = "";
      if (old && (old.agent_id !== m.agentId || old.role !== m.role || row.workspace_path !== workspacePath)
          && old.session_id === m.sessionId) m.sessionId = "";
    }
    db.prepare("DELETE FROM group_members WHERE group_id = ?").run(groupId);
    const stmt = db.prepare(
      `INSERT INTO group_members
       (id, group_id, display_name, role, agent_id, prompt_mode, prompt_text, session_id, sort_order, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const m of members) {
      stmt.run(
        m.id,
        groupId,
        m.displayName,
        m.role,
        m.agentId,
        m.promptMode,
        m.promptText,
        m.sessionId,
        m.sortOrder,
        now,
      );
    }
    return loadGroupFromDb(db, groupId);
  });
}

export function removeGroup(
  dataDir: string,
  params: Data,
): { removed: boolean; id: string } {
  const groupId = validText(params.id, 128).trim();
  assertOpen(dataDir, "group", groupId);
  withTx(dataDir, (db) => {
    assertIdle(db, {kind:"group",id:groupId});
    forgetOwner(db, "group", groupId);
    if (db.prepare("SELECT name FROM sqlite_master WHERE name='run_checkpoints'").get()) {
      db.prepare("DELETE FROM run_checkpoints WHERE run_id IN (SELECT id FROM group_runs WHERE group_id=?)").run(groupId);
      db.prepare("DELETE FROM chat_commands WHERE group_id=?").run(groupId);
    }
    const hasRunSteps = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='run_steps'")
      .get();
    if (hasRunSteps) {
      db.prepare("DELETE FROM run_steps WHERE group_id = ?").run(groupId);
    }
    db.prepare("DELETE FROM group_messages WHERE group_id = ?").run(groupId);
    db.prepare("DELETE FROM group_runs WHERE group_id = ?").run(groupId);
    db.prepare("DELETE FROM group_members WHERE group_id = ?").run(groupId);
    const info = db.prepare("DELETE FROM groups WHERE id = ?").run(groupId);
    if (info.changes === 0) {
      throw new Error("找不到该群聊");
    }
  });
  return { removed: true, id: groupId };
}

export function updateMemberSession(
  dataDir: string,
  memberId: string,
  sessionId: string,
  revision: number,
  created?: {workspace: string; endpoint: string; agent: string},
): void {
  withTx(dataDir, (db) => {
    const change = db.prepare(`UPDATE group_members SET session_id = ? WHERE id = ?
      AND EXISTS (SELECT 1 FROM groups WHERE id = group_members.group_id AND COALESCE(scope_revision,revision) = ?)`).run(
      sessionId.trim(),
      memberId,
      revision,
    );
    if (change.changes && created) {
      const row = db.prepare(`SELECT group_id FROM group_members m JOIN agent_connections a
        ON a.id=m.agent_id WHERE m.id=? AND a.id=? AND a.kind='codex_desktop' AND a.endpoint=?`)
        .get(memberId,created.agent,created.endpoint);
      if (row) recordCreatedThread(db, {kind:"group",id:String(row.group_id)}, memberId,
        created.agent,created.endpoint,created.workspace,sessionId.trim());
    }
  });
}

export function groupDispatch(
  dataDir: string,
  method: string,
  params: Data,
): Data {
  if (method === "group.list") return { groups: listGroups(dataDir) };
  if (method === "group.get") return { group: getGroup(dataDir, params) };
  if (method === "group.create") return { group: createGroup(dataDir, params) };
  if (method === "group.update") return { group: updateGroup(dataDir, params) };
  if (method === "group.pin") return { group: setGroupPinned(dataDir, params) };
  if (method === "group.remove") return removeGroup(dataDir, params);
  throw new Error("不支持的群聊操作");
}

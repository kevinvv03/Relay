import { runCodexCli } from "./chat.js";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { assertIdle, assertOpen, forgetOwner, recordCreatedThread } from "./conversationStore.js";
import { inputRecorder } from "./agentInput.js";
import { assertLegacyCapacity } from "./work/questionResources.js";
import { activeDirect, marker, revise, revisionPreview, visibleDirect } from "./turnRevision.js";
import { iconForKind } from "./agents.js";
import { nowIso, validText, withDb, withTx, type Data } from "./db.js";
import { logError, logInfo } from "./logger.js";
import { runAntigravityDesktopTurn } from "./nativeAntigravity.js";
import { isClaude, runClaudeTurn } from "./nativeClaude.js";
import { runCodexDesktopTurn } from "./nativeCodex.js";
import { runDeepseekTurn } from "./nativeDeepseek.js";
import { runZcodeTurn } from "./nativeZcode.js";
import type { ApiProtocol } from "./providerPresets.js";
import {
  callOpenAiCompatibleStream,
  type ChatTurnMessage,
} from "./transports/httpSse.js";
import { parseAcpCommand, runAcpSession } from "./transports/acp.js";

const activeDirectControllers = new Map<string, AbortController>();

interface DirectThreadRow {
  id: string;
  title: string;
  agent_id: string;
  model: string;
  system_prompt: string;
  context_limit: number;
  auto_title: number;
  pinned?: number;
  last_message_at: string;
  created_at: string;
  updated_at: string;
  agent_name?: string;
  agent_kind?: string;
  agent_endpoint?: string;
  agent_model?: string;
  agent_protocol?: string;
  agent_models_json?: string;
  agent_status?: string;
}

const SAFE_DATA_IMAGE_RE = /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/i;
const MAX_IMAGES_PER_MSG = 4;

function sanitizeImages(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item === "string" && SAFE_DATA_IMAGE_RE.test(item) && item.length <= 4 * 1024 * 1024) {
      out.push(item);
      if (out.length >= MAX_IMAGES_PER_MSG) break;
    }
  }
  return out;
}

function parseImagesJson(raw: string | undefined): string[] {
  if (!raw) return [];
  try {
    return sanitizeImages(JSON.parse(raw));
  } catch {
    return [];
  }
}

interface DirectMessageRow {
  cursor?:number;
  revised?:string;
  id: string;
  thread_id: string;
  role: string;
  content: string;
  reasoning: string;
  status: string;
  error: string;
  model_used: string;
  images_json?: string;
  created_at: string;
  updated_at: string;
}

function parseModels(raw: string | undefined, fallback: string | undefined): string[] {
  const out = new Set<string>();
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) {
        for (const m of parsed) {
          if (typeof m === "string" && m.trim()) out.add(m.trim());
        }
      }
    } catch {
      /* ignore */
    }
  }
  if (fallback?.trim()) out.add(fallback.trim());
  return Array.from(out);
}

function rowToThread(r: DirectThreadRow, lastSnippet = ""): Data {
  const kind = r.agent_kind ?? "";
  return {
    id: r.id,
    title: r.title,
    agentId: r.agent_id,
    model: r.model || r.agent_model || "",
    systemPrompt: r.system_prompt,
    contextLimit: r.context_limit,
    pinned: Boolean(r.pinned),
    lastMessageAt: r.last_message_at || r.updated_at || r.created_at,
    lastSnippet,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    agentName: r.agent_name ?? "",
    agentKind: kind,
    agentEndpoint: r.agent_endpoint ?? "",
    agentStatus: r.agent_status ?? "unavailable",
    agentProtocol: r.agent_protocol ?? "openai_chat",
    agentModels: parseModels(r.agent_models_json, r.agent_model),
    agentIconDataUrl: iconForKind(kind),
  };
}

function rowToMessage(r: DirectMessageRow): Data {
  if (r.revised) return {id:r.id,cursor:r.cursor,threadId:r.thread_id,role:"system",...marker(r.revised),
    status:"sent",createdAt:r.created_at,updatedAt:r.updated_at};
  return {
    id: r.id,
    cursor:r.cursor,
    threadId: r.thread_id,
    role: r.role,
    content: r.content,
    reasoning: r.reasoning,
    status: r.status,
    error: r.error,
    modelUsed: r.model_used,
    images: parseImagesJson(r.images_json),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function queryThread(dataDir: string, id: string): DirectThreadRow | undefined {
  assertOpen(dataDir, "direct", id);
  return withDb(dataDir, (db) =>
    db
      .prepare(
        `SELECT t.id, t.title, t.agent_id, t.model, t.system_prompt, t.context_limit, t.auto_title, t.pinned,
                t.last_message_at, t.created_at, t.updated_at,
                a.name AS agent_name, a.kind AS agent_kind, a.endpoint AS agent_endpoint,
                a.model AS agent_model, a.protocol AS agent_protocol,
                a.models_json AS agent_models_json, a.status AS agent_status
         FROM direct_threads t
         LEFT JOIN agent_connections a ON a.id = t.agent_id
         WHERE t.id = ?`,
      )
      .get(id),
  ) as DirectThreadRow | undefined;
}

export function listDirectThreads(dataDir: string): Data[] {
  return withDb(dataDir, (db) => {
    const rows = db
      .prepare(
        `SELECT t.id, t.title, t.agent_id, t.model, t.system_prompt, t.context_limit, t.auto_title, t.pinned,
                t.last_message_at, t.created_at, t.updated_at,
                a.name AS agent_name, a.kind AS agent_kind, a.endpoint AS agent_endpoint,
                a.model AS agent_model, a.protocol AS agent_protocol,
                a.models_json AS agent_models_json, a.status AS agent_status
         FROM direct_threads t
         LEFT JOIN agent_connections a ON a.id = t.agent_id
         WHERE NOT EXISTS (SELECT 1 FROM conversation_archives WHERE kind='direct' AND owner=t.id)
         ORDER BY t.pinned DESC, COALESCE(NULLIF(t.last_message_at, ''), t.created_at) DESC`,
      )
      .all() as unknown as DirectThreadRow[];

    const lastStmt = db.prepare(
      `SELECT content FROM direct_messages WHERE thread_id = ? AND ${activeDirect} ORDER BY rowid DESC LIMIT 1`,
    );
    return rows.map((r) => {
      const last = lastStmt.get(r.id) as { content?: string } | undefined;
      const snippet = (last?.content ?? "").replace(/[#*`>]/g, "").replace(/\s+/g, " ").trim().slice(0, 48);
      return rowToThread(r, snippet);
    });
  });
}

export function createDirectThread(dataDir: string, params: Data): Data {
  const agentId = validText(params.agentId, 128).trim();
  const agent = withDb(dataDir, (db) =>
    db
      .prepare("SELECT id, name, model, kind FROM agent_connections WHERE id = ?")
      .get(agentId),
  ) as { id: string; name: string; model: string; kind:string } | undefined;
  if (!agent) throw new Error("所选 Agent 连接不存在");
  if (agent.kind === "antigravity_cli") throw Error("Antigravity CLI 仅支持群聊，请选择 Antigravity 应用进行私聊");

  const id = randomUUID().replaceAll("-", "");
  const model = String(params.model ?? "").trim() || agent.model || "";
  const title =
    String(params.title ?? "").trim().slice(0, 80) ||
    (model ? `${agent.name} · ${model}` : agent.name);
  const systemPrompt = String(params.systemPrompt ?? "").trim().slice(0, 8000);
  const contextLimit = Math.max(
    1,
    Math.min(100, Number.isFinite(Number(params.contextLimit)) ? Math.floor(Number(params.contextLimit)) : 20),
  );
  const now = nowIso();

  withDb(dataDir, (db) => {
    db.prepare(
      `INSERT INTO direct_threads
       (id, title, agent_id, model, system_prompt, context_limit, auto_title, last_message_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, '', ?, ?)`,
    ).run(id, title, agentId, model, systemPrompt, contextLimit, String(params.title ?? '').trim() ? 0 : 1, now, now);
  });

  const saved = queryThread(dataDir, id);
  return rowToThread(saved!);
}

export function updateDirectThread(dataDir: string, params: Data): Data {
  const id = validText(params.id, 128).trim();
  const existing = queryThread(dataDir, id);
  if (!existing) throw new Error("私聊会话不存在");

  const title =
    typeof params.title === "string" && params.title.trim()
      ? params.title.trim().slice(0, 80)
      : existing.title;
  const model =
    typeof params.model === "string" ? params.model.trim().slice(0, 160) : existing.model;
  const systemPrompt =
    typeof params.systemPrompt === "string"
      ? params.systemPrompt.trim().slice(0, 8000)
      : existing.system_prompt;
  const contextLimit =
    params.contextLimit !== undefined && Number.isFinite(Number(params.contextLimit))
      ? Math.max(1, Math.min(100, Math.floor(Number(params.contextLimit))))
      : existing.context_limit;

  withTx(dataDir, (db) => {
    if (model !== existing.model || systemPrompt !== existing.system_prompt) {
      if (activeDirectControllers.has(id)) throw new Error("请等待当前回复完成");
      forgetOwner(db, "direct", id);
      db.prepare("DELETE FROM direct_bindings WHERE id=?").run(id);
    }
    db.prepare(
      `UPDATE direct_threads
       SET title = ?, model = ?, system_prompt = ?, context_limit = ?, updated_at = ?, auto_title = ?
       WHERE id = ?`,
    ).run(title, model, systemPrompt, contextLimit, nowIso(),
      typeof params.title === "string" && params.title.trim() ? 0 : existing.auto_title, id);
  });
  return rowToThread(queryThread(dataDir, id)!);
}

export function removeDirectThread(dataDir: string, params: Data): Data {
  const id = validText(params.id, 128).trim();
  assertOpen(dataDir,"direct",id);
  withTx(dataDir, (db) => {
    assertIdle(db, {kind:"direct",id});
    forgetOwner(db, "direct", id);
    db.prepare("DELETE FROM direct_bindings WHERE id=?").run(id);
    db.prepare("DELETE FROM direct_messages WHERE thread_id = ?").run(id);
    db.prepare("DELETE FROM direct_threads WHERE id = ?").run(id);
  });
  return { removed: true, id };
}

export function clearDirectThread(dataDir: string, params: Data): Data {
  const id = validText(params.id, 128).trim();
  assertOpen(dataDir,"direct",id);
  withTx(dataDir, (db) => {
    assertIdle(db, {kind:"direct",id});
    forgetOwner(db, "direct", id);
    db.prepare("DELETE FROM direct_bindings WHERE id=?").run(id);
    db.prepare("DELETE FROM direct_messages WHERE thread_id = ?").run(id);
    db.prepare("UPDATE direct_threads SET history_revision=history_revision+1, last_message_at = '', updated_at = ? WHERE id = ?").run(
      nowIso(),
      id,
    );
  });
  return { cleared: true, id };
}

export function getDirectState(dataDir: string, threadId: string, page:Data = {}): Data {
  const thread = queryThread(dataDir, threadId);
  if (!thread) throw new Error("私聊会话不存在");
  if (page.metadataOnly === true) return {thread:rowToThread(thread)};
  const {messages,historyRevision,hasOlder,hasNewer} = withDb(dataDir, db=>{
    const historyRevision = Number(db.prepare("SELECT history_revision FROM direct_threads WHERE id=?")
      .get(threadId)?.history_revision);
    // A revision or answer selection can replace a row behind the cursor.
    const reset = page.historyRevision !== undefined && historyRevision !== page.historyRevision;
    const cursor = (v:unknown)=>!reset && typeof v === "number" && Number.isSafeInteger(v) && v>0 ? v : 0;
    const after = cursor(page.after);
    const before = cursor(page.before);
    const limit = typeof page.limit === "number" && Number.isSafeInteger(page.limit)
      ? Math.min(120,Math.max(1,page.limit)) : 60;
    const fields = `rowid AS cursor, id,thread_id,role,content,reasoning,status,error,model_used,images_json,created_at,updated_at,
      (SELECT action FROM turn_revisions t WHERE t.kind='direct' AND t.message_id=direct_messages.id) AS revised`;
    const messages = db.prepare(`SELECT ${fields} FROM direct_messages WHERE thread_id=? AND ${visibleDirect}
      AND rowid ${after ? ">" : "<"} ? ORDER BY rowid ${after ? "ASC" : "DESC"} LIMIT ?`)
      .all(threadId,after || before || Number.MAX_SAFE_INTEGER,limit+1) as unknown as DirectMessageRow[];
    const more = messages.length > limit;
    if (more) messages.pop();
    if (!after) messages.reverse();
    if (after && typeof page.runningId === "string") {
      const stream = db.prepare(`SELECT ${fields} FROM direct_messages WHERE thread_id=? AND id=?
        AND role='assistant' AND rowid<=? AND ${visibleDirect} AND (status!='running' OR updated_at!=?)`)
        .get(threadId,page.runningId,after,String(page.runningAt ?? "")) as unknown as DirectMessageRow|undefined;
      if (stream) messages.unshift(stream);
    }
    return {messages,historyRevision,hasOlder:!after && more,hasNewer:Boolean(after && more)};
  });
  return {
    thread: rowToThread(thread),historyRevision,hasOlder,hasNewer,
    canOpenClaude: thread.agent_kind === "claude_desktop" && withDb(dataDir, db => Boolean(
      db.prepare("SELECT 1 FROM direct_bindings WHERE id=? AND endpoint=?").get(threadId, thread.agent_endpoint ?? ""),
    )),
    messages: withDb(dataDir, db => {
      // Start at the page of selected IDs. A normal join with ORDER BY
      // rowid may scan every message in the thread once for *each* reply.
      const ids = messages.filter(m=>m.role==="assistant" && !m.revised).map(m=>m.id);
      const byAnswer = new Map<string, Data[]>();
      if (ids.length) {
        const prior = db.prepare(`SELECT a.selected_id,m.* FROM json_each(?) page
          CROSS JOIN direct_alternates a ON a.selected_id=page.value
          CROSS JOIN direct_messages m ON m.id=a.message_id
          WHERE m.thread_id=? AND m.role='assistant' ORDER BY m.rowid DESC`)
          .all(JSON.stringify(ids),threadId) as unknown as (DirectMessageRow & {selected_id:string})[];
        for (const row of prior) {
          const previous=byAnswer.get(row.selected_id) ?? [];
          previous.push(rowToMessage(row));
          byAnswer.set(row.selected_id,previous);
        }
      }
      return messages.map(row=>{
        const item = rowToMessage(row);
        const previous=byAnswer.get(row.id);
        if (previous) item.alternates=previous;
        return item;
      });
    }),
    streaming: activeDirectControllers.has(threadId),
    lastTurn: activeDirectControllers.has(threadId) ? undefined :
      withDb(dataDir, db=>revisionPreview(db,{kind:"direct",id:threadId})),
  };
}

export function recoverStaleDirectRuns(dataDir: string): number {
  const now = nowIso();
  return withDb(dataDir, (db) => {
    const res = db
      .prepare(
        `UPDATE direct_messages
         SET status = 'failed', error = '应用重启前未完成', updated_at = ?
         WHERE status = 'running'`,
      )
      .run(now);
    return Number(res.changes ?? 0);
  });
}

export function abortAllDirectRuns(): number {
  let count = 0;
  for (const [, ctrl] of activeDirectControllers) {
    ctrl.abort();
    count++;
  }
  activeDirectControllers.clear();
  return count;
}

function updateAssistantMessage(
  dataDir: string,
  msgId: string,
  patch: {
    content?: string;
    reasoning?: string;
    status?: string;
    error?: string;
  },
): void {
  const now = nowIso();
  withDb(dataDir, (db) => {
    const sets: string[] = ["updated_at = ?"];
    const args: Array<string> = [now];
    if (patch.content !== undefined) {
      sets.push("content = ?");
      args.push(patch.content);
    }
    if (patch.reasoning !== undefined) {
      sets.push("reasoning = ?");
      args.push(patch.reasoning);
    }
    if (patch.status !== undefined) {
      sets.push("status = ?");
      args.push(patch.status);
    }
    if (patch.error !== undefined) {
      sets.push("error = ?");
      args.push(patch.error);
    }
    args.push(msgId);
    db.prepare(`UPDATE direct_messages SET ${sets.join(", ")} WHERE id = ?`).run(...args);
    // A failed candidate appears under its prior answer even though its own
    // row was hidden from the incremental feed during regeneration.
    if (patch.status === "failed" || patch.status === "cancelled")
      db.prepare(`UPDATE direct_threads SET history_revision=history_revision+1 WHERE id IN
        (SELECT m.thread_id FROM direct_messages m JOIN direct_alternates a ON a.message_id=m.id WHERE m.id=?)`).run(msgId);
  });
}

// Storage is complete. For a request, always keep the current message and
// instructions, then include the newest whole successful exchanges that fit.
// Byte budgets bound request size, without assuming a provider's tokenizer.
export function directContext(
  dataDir:string, threadId:string, assistantId:string, instructions:string, replaced = "",
): ChatTurnMessage[] {
  const system = instructions.trim();
  const recent: ChatTurnMessage[] = [];
  let bytes = Buffer.byteLength(system);
  let media = 0;
  withDb(dataDir, db=>{
    const rows = db.prepare(`SELECT role, content, images_json, status FROM direct_messages
      WHERE thread_id=? AND id NOT IN (?,?) AND ${activeDirect} ORDER BY rowid DESC`).iterate(threadId,assistantId,replaced);
    let reply: ChatTurnMessage | undefined;
    for (const row of rows) {
      const content = String(row.content);
      if (row.role === "assistant") {
        reply = row.status === "succeeded" && content ? {role:"assistant",content} : undefined;
        continue;
      }
      if (row.role !== "user" || row.status !== "sent" || (!reply && recent.length)) continue;
      const images = parseImagesJson(String(row.images_json));
      if (!content && !images.length) { reply = undefined; continue; }
      bytes += Buffer.byteLength(content) + Buffer.byteLength(reply?.content ?? "") + 128;
      media += images.reduce((sum,img)=>sum+img.length,0);
      if (recent.length && (bytes > 96 * 1024 || media > 16 * 1024 * 1024)) break;
      if (reply) recent.push(reply);
      recent.push({role:"user",content,...(images.length ? {images} : {})});
      reply = undefined;
    }
  });
  if (system) recent.push({role:"system",content:system});
  return recent.reverse();
}

function prepareAssistantGeneration(
  dataDir: string,
  thread: DirectThreadRow,
  secret: string,
  replaced?: string,
) {
  const threadId = thread.id;
  if (activeDirectControllers.has(threadId)) {
    throw new Error("当前会话正在生成中，请先停止");
  }
  const model = thread.model || thread.agent_model || "";
  const assistantId = randomUUID().replaceAll("-", "");
  const now = nowIso();

  withTx(dataDir, (db) => {
    assertLegacyCapacity(db,"",[{agentKind:thread.agent_kind,agentEndpoint:thread.agent_endpoint}]);
    db.prepare(
      `INSERT INTO direct_messages
       (id, thread_id, role, content, reasoning, status, error, model_used, created_at, updated_at)
       VALUES (?, ?, 'assistant', '', '', 'running', '', ?, ?, ?)`,
    ).run(assistantId, threadId, model, now, now);
    db.prepare(
      "UPDATE direct_threads SET last_message_at = ?, updated_at = ? WHERE id = ?",
    ).run(now, now, threadId);
  });

  // Keep the selected answer live until the candidate and its native binding
  // can both be published. Crash recovery simply fails the hidden candidate.
  if (replaced) withDb(dataDir,db=>db.prepare("INSERT INTO direct_alternates VALUES (?,?)").run(assistantId,replaced));
  const messages = directContext(dataDir, threadId, assistantId, thread.system_prompt, replaced);

  const controller = new AbortController();
  const launch = async () => {
    activeDirectControllers.set(threadId, controller);
    try {
      let lastFlush = 0;
      const flushDelta = (text: string, reasoning = "") => {
        const ts = Date.now();
        if (ts - lastFlush < 120) return;
        lastFlush = ts;
        updateAssistantMessage(dataDir, assistantId, { content: text, reasoning });
      };

      const kind = thread.agent_kind ?? "";
      const onInput = inputRecorder(dataDir, "direct", assistantId, kind);
      let bind: (() => void) | undefined;
      let ok = false;
      let reply = "";
      let reasoning = "";
      let error = "";

      const last = messages.at(-1);
      const history = messages.filter(m=>m.role!=="system").map(m=>m.role+": "+m.content).join("\n");
      if (last?.images?.length && !["openai_compat","codex_desktop"].includes(kind))
        throw new Error("此连接不支持图片，请切换到 Codex 原生或多模态 API");
      if (kind === "openai_compat") {
        const protocol: ApiProtocol =
          thread.agent_protocol === "anthropic_messages"
            ? "anthropic_messages"
            : "openai_chat";
        const res = await callOpenAiCompatibleStream({
          onInput,
          endpoint: thread.agent_endpoint ?? "",
          protocol,
          model,
          apiKey: secret,
          messages,
          signal: controller.signal,
          onDelta: (t, r) => flushDelta(t, r ?? ""),
        });
        ok = res.ok;
        reply = res.reply;
        reasoning = res.reasoning ?? "";
        error = res.error;
      } else if (isClaude(kind)) {
        const endpoint = thread.agent_endpoint ?? "";
        const bound = replaced ? undefined : withDb(dataDir, db => db.prepare("SELECT session FROM direct_bindings WHERE id=? AND endpoint=?")
          .get(threadId, endpoint)) as { session: string } | undefined;
        const cwd = join(dataDir, "direct-sandbox", threadId);
        mkdirSync(cwd, { recursive: true, mode: 0o700 });
        const result = await runClaudeTurn({
          onInput,
          kind, endpoint, model, sessionId: bound?.session, workspacePath: cwd,
          prompt: bound || messages.filter(m => m.role === "user").length === 1 ? last?.content ?? "" : history,
          systemPrompt: thread.system_prompt, signal: controller.signal,
        });
        if (!bound && result.ok && result.sessionId && !controller.signal.aborted) {
          const session = result.sessionId;
          bind = () => withTx(dataDir, db => db.prepare(`INSERT OR REPLACE INTO direct_bindings
            SELECT t.id, ?, a.endpoint FROM direct_threads t JOIN agent_connections a ON a.id=t.agent_id
            WHERE t.id=? AND a.kind=? AND a.endpoint=?`).run(session, threadId, kind, endpoint));
        }
        ({ ok, reply, error } = result);
      } else if (kind === "codex_cli") {
        const cwd = join(dataDir,"direct-sandbox",threadId);
        mkdirSync(cwd,{recursive:true,mode:0o700});
        const response = await runCodexCli({
          ctx:{controller,paused:false},readOnly:true,ephemeral:true,workspacePath:cwd,
          prompt:history,systemPrompt:thread.system_prompt,onDelta:flushDelta,
        },thread.agent_endpoint || "codex",model,"",onInput);
        ({ok,reply,error} = response);
      } else if (kind === "codex_desktop") {
        const endpoint = thread.agent_endpoint || "";
        const bound = replaced ? undefined : withDb(dataDir, db=>db.prepare("SELECT session FROM direct_bindings WHERE id=? AND endpoint=?")
          .get(threadId,endpoint)) as {session:string}|undefined;
        const cwd = join(dataDir, "direct-sandbox",threadId);
        mkdirSync(cwd,{recursive:true});
        const res = await runCodexDesktopTurn({
          onInput,
          socketPath: endpoint,
          workspacePath: cwd,
          prompt: bound || messages.filter(m=>m.role==="user").length===1 ? last?.content ?? "" : history,
          threadId: bound?.session,
          images: last?.images,
          model, systemPrompt:thread.system_prompt,
          readOnly: true,
          ephemeral: false,
          threadTitle: thread.title,
          signal: controller.signal,
          onDelta: (t) => flushDelta(t, ""),
        });
        if (res.ok && res.threadId && !controller.signal.aborted) {
          const session = res.threadId;
          bind = () => withTx(dataDir, db=>{
            db.prepare("INSERT OR REPLACE INTO direct_bindings VALUES (?,?,?)").run(threadId,session,endpoint);
            if (!bound) recordCreatedThread(db, {kind:"direct",id:threadId}, "", thread.agent_id,endpoint,cwd,session);
          });
        }
        ok = res.ok;
        reply = res.reply;
        error = res.error;
      } else if (kind === "antigravity_desktop") {
        const endpoint = thread.agent_endpoint || "";
        const bound = replaced ? undefined : withDb(dataDir, (db) =>
          db.prepare("SELECT session FROM direct_bindings WHERE id=? AND endpoint=?")
            .get(threadId, endpoint),
        ) as { session: string } | undefined;
        const latestUser = bound
          ? last?.content ?? ""
          : [thread.system_prompt, history].filter(Boolean).join("\n");
        const res = await runAntigravityDesktopTurn({
          onInput,
          dataDir,
          runId: assistantId,
          conversationId: bound?.session ?? "",
          workspacePath: "",
          title: "Relay · 私聊",
          model,
          prompt: latestUser,
          signal: controller.signal,
          onDelta: (t) => flushDelta(t, ""),
        });
        if (res.ok && res.conversationId && !controller.signal.aborted)
          bind = () => withDb(dataDir, db => db.prepare("INSERT OR REPLACE INTO direct_bindings VALUES (?,?,?)")
            .run(threadId, res.conversationId!, endpoint));
        ok = res.ok;
        reply = res.reply;
        error = res.error;
      } else if (kind === "zcode_desktop" || kind === "zcode_cli") {
        const directCwd = join(dataDir, "direct-sandbox", kind === "zcode_desktop" ? threadId : "");
        mkdirSync(directCwd, { recursive: true });
        const conversation = messages
          .filter((m) => m.role === "user" || m.role === "assistant")
          .map((m) => `${m.role === "user" ? "用户" : "助手"}: ${m.content}`)
          .join("\n\n");
        const res = await runZcodeTurn({
          onInput,
          desktop: kind === "zcode_desktop", noTools: true,
          endpoint: thread.agent_endpoint || (kind === "zcode_desktop" ? "/Applications/ZCode.app" : "zcode"),
          workspacePath: directCwd,
          prompt: conversation || messages.filter((m) => m.role === "user").pop()?.content || "",
          systemPrompt: thread.system_prompt || undefined,
          readOnly: true,
          signal: controller.signal,
          onDelta: (t) => flushDelta(t, ""),
        });
        ok = res.ok;
        reply = res.reply;
        error = res.error;
      } else if (kind === "deepseek_desktop" || kind === "deepseek_cli") {
        const directCwd = join(dataDir, "direct-sandbox", kind === "deepseek_desktop" ? threadId : "");
        mkdirSync(directCwd, { recursive: true });
        const conversation = messages
          .filter((m) => m.role === "user" || m.role === "assistant")
          .map((m) => `${m.role === "user" ? "用户" : "助手"}: ${m.content}`)
          .join("\n\n");
        const res = await runDeepseekTurn({
          onInput,
          desktop: kind === "deepseek_desktop", readOnly: true,
          endpoint:
            thread.agent_endpoint ||
            (kind === "deepseek_desktop" ? "/Applications/DeepSeek Harness.app" : "dsh"),
          workspacePath: directCwd,
          prompt: conversation || messages.filter((m) => m.role === "user").pop()?.content || "",
          systemPrompt: thread.system_prompt || undefined,
          signal: controller.signal,
          onDelta: (t) => flushDelta(t, ""),
        });
        ok = res.ok;
        reply = res.reply;
        error = res.error;
      } else if (kind === "acp_stdio") {
        const parsed = parseAcpCommand(thread.agent_endpoint || "");
        if (!parsed) {
          error = `ACP 启动命令无效：${thread.agent_endpoint || "未配置"}`;
        } else {
          const directCwd = join(dataDir, "direct-sandbox");
          mkdirSync(directCwd, { recursive: true });
          const conversation = messages
            .filter((m) => m.role === "user" || m.role === "assistant")
            .map((m) => `${m.role === "user" ? "用户" : "助手"}: ${m.content}`)
            .join("\n\n");
          const promptText =
            (thread.system_prompt ? `${thread.system_prompt}\n\n` : "") +
            (conversation || messages.filter((m) => m.role === "user").pop()?.content || "");
          const res = await runAcpSession({
            onInput,
            command: parsed.command,
            args: parsed.args,
            cwd: directCwd,
            prompt: promptText,
            readOnly: true,
            signal: controller.signal,
            onDelta: (t) => flushDelta(t, ""),
          });
          ok = res.ok;
          reply = res.reply;
          error = res.error;
        }
      } else {
        error = `私聊暂不支持该 Agent 类型：${kind || "未绑定"}`;
      }

      if (controller.signal.aborted) {
        updateAssistantMessage(dataDir, assistantId, {
          status: "cancelled",
          error: "已停止生成",
        });
      } else if (ok && reply.trim()) {
        withTx(dataDir,()=>{
          if (replaced) {
            selectAnswer(dataDir,threadId,replaced,assistantId);
          }
          bind?.();
          updateAssistantMessage(dataDir,assistantId,{content:reply,reasoning,status:"succeeded",error:""});
        });
        logInfo("direct.reply.ok", { threadId, kind, model }, dataDir);
      } else {
        updateAssistantMessage(dataDir, assistantId, {
          content: reply,
          reasoning,
          status: "failed",
          error: error || "生成失败",
        });
        logError("direct.reply.error", { threadId, kind, model, error }, dataDir);
      }
    } catch (err) {
      updateAssistantMessage(dataDir, assistantId, {
        status: controller.signal.aborted ? "cancelled" : "failed",
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      if (activeDirectControllers.get(threadId) === controller) {
        activeDirectControllers.delete(threadId);
      }
    }
  };

  return { launch, messageId: assistantId, threadId };
}

export function sendDirectMessage(dataDir: string, params: Data): Data {
  return sendOrRevise(dataDir,params,false);
}

function sendOrRevise(dataDir:string, params:Data, revision:boolean):Data {
  const threadId = validText(params.threadId, 128).trim();
  const images = revision ? [] : sanitizeImages(params.images);
  const rawContent = typeof params.content === "string" ? params.content.trim() : "";
  if (!(revision && params.action === "withdraw") && !rawContent && images.length === 0) {
    throw new Error("请输入消息内容或附加图片");
  }
  const content = rawContent ? validText(rawContent, 32000).trim() : "";
  const thread = queryThread(dataDir, threadId);
  if (!thread) throw new Error("私聊会话不存在");
  if (activeDirectControllers.has(threadId)) {
    throw new Error("当前会话正在生成中，请先停止");
  }

  const userMsgId = randomUUID().replaceAll("-", "");
  const now = nowIso();
  const started = withTx(dataDir, (db) => {
    if (revision) {
      revise(db,{kind:"direct",id:threadId},params);
      db.prepare("UPDATE direct_threads SET history_revision=history_revision+1 WHERE id=?").run(threadId);
      db.prepare("DELETE FROM direct_bindings WHERE id=?").run(threadId);
    }
    const isFirstMessage = !db.prepare(`SELECT 1 FROM direct_messages WHERE thread_id=? AND ${activeDirect} LIMIT 1`)
      .get(threadId);
    if (revision && params.action === "withdraw") {
      if (isFirstMessage && thread.auto_title)
        db.prepare("UPDATE direct_threads SET title=?,updated_at=? WHERE id=?").run(thread.agent_name || "私聊",now,threadId);
      return;
    }
    db.prepare(
      `INSERT INTO direct_messages
       (id, thread_id, role, content, reasoning, status, error, model_used, images_json, created_at, updated_at)
       VALUES (?, ?, 'user', ?, '', 'sent', '', '', ?, ?, ?)`,
    ).run(userMsgId, threadId, content, JSON.stringify(images), now, now);
    if (isFirstMessage && thread.auto_title) {
      const autoTitle = (content || "图片对话").replace(/\s+/g, " ").trim().slice(0, 28);
      if (autoTitle) {
        db.prepare("UPDATE direct_threads SET title = ?, updated_at = ? WHERE id = ?").run(
          autoTitle,
          now,
          threadId,
        );
      }
    }
    return prepareAssistantGeneration(dataDir,queryThread(dataDir,threadId)!,String(params._secret ?? "").trim());
  });
  if (!started) return {withdrawn:true};
  const {launch,...receipt} = started;
  void launch();
  return { userMessageId: userMsgId, ...receipt };
}

// Native threads can no longer be resumed safely once the user chooses
// an older answer. The next prompt reconstructs the visible conversation.
function selectAnswer(dir:string,threadId:string,replaced:string,assistantId:string) {
  withDb(dir,db=>{
    const changed = db.prepare("DELETE FROM direct_alternates WHERE message_id=? AND selected_id=?")
      .run(assistantId,replaced);
    if (!changed.changes) throw Error("原回复已变更");
    db.prepare("UPDATE direct_alternates SET selected_id=? WHERE selected_id=?").run(assistantId,replaced);
    db.prepare("INSERT INTO direct_alternates VALUES (?,?)").run(replaced,assistantId);
    db.prepare("DELETE FROM direct_bindings WHERE id=?").run(threadId);
    db.prepare("UPDATE direct_threads SET history_revision=history_revision+1,updated_at=? WHERE id=?").run(nowIso(),threadId);
  });
}

function selectPrevious(dir:string,params:Data) {
  const threadId = validText(params.threadId,128);
  const answer = validText(params.messageId,128);
  const previous = validText(params.selectedId,128);
  assertOpen(dir,"direct",threadId);
  return withTx(dir,db=>{
    assertIdle(db,{kind:"direct",id:threadId});
    const current = db.prepare(`SELECT id FROM direct_messages WHERE thread_id=? AND ${visibleDirect}
      ORDER BY rowid DESC LIMIT 1`).get(threadId);
    if (current?.id !== previous || !db.prepare(`SELECT 1 FROM direct_messages
        WHERE thread_id=? AND id=? AND role='assistant' AND status='succeeded'`).get(threadId,answer))
      throw Error("仅可切换最新一轮的有效回答");
    selectAnswer(dir,threadId,previous,answer);
    return {messageId:answer};
  });
}

export function regenerateDirectMessage(dataDir: string, params: Data): Data {
  const threadId = validText(params.threadId, 128).trim();
  const thread = queryThread(dataDir, threadId);
  if (!thread) throw new Error("私聊会话不存在");
  if (activeDirectControllers.has(threadId)) {
    throw new Error("当前会话正在生成中，请先停止");
  }

  const lastAssistant = withDb(dataDir, (db) =>
    db
      .prepare(
        `SELECT id FROM direct_messages WHERE thread_id = ? AND role = 'assistant'
         AND ${activeDirect} AND rowid=(SELECT rowid FROM direct_messages
           WHERE thread_id=? AND ${visibleDirect} ORDER BY rowid DESC LIMIT 1)`,
      )
      .get(threadId,threadId),
  ) as { id: string } | undefined;
  if (!lastAssistant) throw Error("没有可重新生成的回复");
  const {launch,...receipt} = withTx(dataDir, ()=>
    prepareAssistantGeneration(dataDir,thread,String(params._secret ?? "").trim(),lastAssistant.id));
  void launch();
  return receipt;
}

export function stopDirectGeneration(dataDir: string, params: Data): Data {
  const threadId = validText(params.threadId, 128).trim();
  const ctrl = activeDirectControllers.get(threadId);
  if (ctrl) {
    ctrl.abort();
  }
  return { stopped: Boolean(ctrl), threadId };
}

export function directDispatch(
  dataDir: string,
  method: string,
  params: Data,
): Data {
  if (method === "direct.list") return { threads: listDirectThreads(dataDir) };
  if (method === "direct.create") return { thread: createDirectThread(dataDir, params) };
  if (method === "direct.update") return { thread: updateDirectThread(dataDir, params) };
  if (method === "direct.pin") {
    const id = validText(params.id, 128).trim();
    assertOpen(dataDir,"direct",id);
    if (typeof params.pinned !== "boolean") {
      throw new Error("pinned 参数必须为布尔值");
    }
    const pinned = params.pinned ? 1 : 0;
    withDb(dataDir, (db) => {
      const info = db
        .prepare("UPDATE direct_threads SET pinned = ? WHERE id = ?")
        .run(pinned, id);
      if (info.changes === 0) throw new Error("私聊会话不存在");
    });
    const updated = listDirectThreads(dataDir).find((t) => t.id === id);
    return { thread: updated ?? rowToThread(queryThread(dataDir, id)!) };
  }
  if (method === "direct.remove") return removeDirectThread(dataDir, params);
  if (method === "direct.clear") return clearDirectThread(dataDir, params);
  if (method === "direct.state") {
    return getDirectState(dataDir, validText(params.threadId, 128).trim(),params);
  }
  if (method === "direct.send") return sendDirectMessage(dataDir, params);
  if (method === "direct.revise") return sendOrRevise(dataDir,params,true);
  if (method === "direct.selectReply") return selectPrevious(dataDir,params);
  if (method === "direct.regenerate") return regenerateDirectMessage(dataDir, params);
  if (method === "direct.stop") return stopDirectGeneration(dataDir, params);
  throw new Error("不支持的私聊操作");
}

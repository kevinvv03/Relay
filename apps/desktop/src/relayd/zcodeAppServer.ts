import { spawn, type ChildProcess } from "node:child_process";
import { crc32 } from "node:zlib";
import { randomUUID } from "node:crypto";
import type { AgentRunResult } from "./adapters/types.js";
import type { InputRecorder } from "./agentInput.js";

export const ZCODE_DESKTOP_MODEL_HINT =
  "ZCode 桌面引擎未提供可用模型。桌面登录不一定授权外部调用，请在 ZCode「设置 → 模型设置」配置可用服务商并选择默认模型";
const MODEL_ERROR = "ZCode 尚未选择模型。" + ZCODE_DESKTOP_MODEL_HINT;
const PROTOCOL_ERROR = "ZCode 桌面协议响应异常，请检查应用版本后重试";
const LOGIN_ERROR = "ZCode 模型授权失败，请在应用中检查登录和服务商权限";
const INTERACTION_ERROR = "ZCode 正在等待人工确认，Relay 未代为授权，请在应用中检查任务权限";
const SESSION_ID = /^sess_[A-Za-z0-9_-]{4,128}$/;
const LIMIT = 8 * 1024 * 1024;

type Fields = Record<string, unknown>;
function fields(value: unknown): Fields {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Fields : {};
}

function failure(detail: unknown): string {
  // Provider errors, protocol exceptions and stderr may contain request data.
  const text = typeof detail === "string" ? detail : JSON.stringify(detail ?? "");
  if (/unauthorized|forbidden|authentication|invalid.api.key|\b40[13]\b|登录|凭据/i.test(text))
    return LOGIN_ERROR;
  if (/select a model|model.not.found|model.not.available|invalid.model.request|missing.model|reasoning level|provider.not.found|selection.missing/i.test(text))
    return MODEL_ERROR;
  if (/rate.limit|quota|\b429\b|额度/i.test(text)) return "ZCode 模型服务暂时限流，请检查额度后重试";
  if (/econnrefused|enotfound|fetch failed|network error/i.test(text))
    return "ZCode 无法连接模型服务，请检查网络和服务商设置";
  return PROTOCOL_ERROR;
}

// Long histories can span several wire fragments. This single-topic stdio
// connection only accepts contiguous, checksummed UTF-8 frames.
function frameDecoder() {
  let parts: Buffer[] = [];
  let activeId = "";
  let bytes = 0;
  return (params: Fields): Fields | undefined => {
    if (params.kind === "complete" && !parts.length) return fields(params.frame);
    const checksum = fields(params.checksum);
    if (params.kind !== "fragment" || typeof params.logicalFrameId !== "string" ||
        (parts.length && activeId !== params.logicalFrameId) || params.fragmentIndex !== parts.length ||
        typeof params.fragmentCount !== "number" || params.fragmentCount <= parts.length ||
        params.fragmentCount > 1024 || typeof params.dataBase64 !== "string" ||
        typeof params.logicalBytes !== "number" || params.logicalBytes > 16 * 1024 * 1024)
      throw new Error(PROTOCOL_ERROR);
    activeId = params.logicalFrameId;
    const part = Buffer.from(params.dataBase64, "base64");
    bytes += part.length;
    if (bytes > params.logicalBytes) throw new Error(PROTOCOL_ERROR);
    parts.push(part);
    if (parts.length < params.fragmentCount) return;
    const data = Buffer.concat(parts);
    parts = [];
    bytes = 0;
    if (params.logicalBytes !== data.length || checksum.algorithm !== "crc32" ||
        checksum.value !== crc32(data).toString(16).padStart(8, "0")) throw new Error(PROTOCOL_ERROR);
    return fields(JSON.parse(data.toString("utf8")));
  };
}

interface Options {
  command: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  killProcessGroup: (proc: ChildProcess, signal: NodeJS.Signals) => void;
  sessionId?: string;
  prompt: string;
  systemPrompt?: string;
  readOnly?: boolean;
  noTools?: boolean;
  signal: AbortSignal;
  idleMs: number;
  maxMs: number;
  onSpawn?: (proc: ChildProcess | undefined) => void;
  onDelta?: (text: string) => void;
  onInput?: InputRecorder;
}

// https://github.com/zai-org/ZCode/blob/main/docs/zcode-protocol.md
// The strict NDJSON envelope excludes the jsonrpc field. session/create and
// session/resume carry the tool policy. Only a V4 sendText starts inference.
export function runZcodeAppServer(opts: Options): Promise<AgentRunResult> {
  if (opts.sessionId && !SESSION_ID.test(opts.sessionId)) {
    return Promise.resolve({ ok: false, reply: "", error: "ZCode 会话标识无效，请新建会话" });
  }
  const workspace = { workspaceKey: opts.cwd, workspacePath: opts.cwd };
  const readOnly = opts.readOnly !== false;
  const toolAllowlist = opts.noTools ? [] : readOnly
    ? ["Read", "Glob", "Grep"]
    : ["Read", "Glob", "Grep", "Edit", "Write"];
  const start = { workspace, toolAllowlist, mcpServers: [] };
  const text = [opts.systemPrompt?.trim(), opts.prompt].filter(Boolean).join("\n\n");
  const clientId = randomUUID();
  const commandId = randomUUID();
  return new Promise((resolve) => {
    const child = spawn(opts.command, [...opts.args, "app-server", "--stdio", "--surface", "desktop"], {
      cwd: opts.cwd, detached: true, stdio: ["pipe", "pipe", "pipe"], env: opts.env,
    });
    let sessionId = "";
    let modelSelection: Fields = {};
    let subscription = "";
    let sequence = -1;
    let turnId = "";
    let dispatched = false;
    let accepted = false;
    let completed = false;
    let reply = "";
    let buffer = "";
    let stderr = "";
    let settled = false;
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    const rows = new Map<number, string>();
    const decodeFrame = frameDecoder();
    const idle = setTimeout(() => finish("ZCode 桌面引擎长时间无响应"), opts.idleMs);
    const limit = setTimeout(() => finish("ZCode 桌面执行超时"), opts.maxMs);
    const cancel = () => finish("任务已取消");
    function finish(error: string) {
      if (settled) return;
      settled = true;
      clearTimeout(idle);
      clearTimeout(limit);
      opts.signal.removeEventListener("abort", cancel);
      if (child.exitCode === null && child.signalCode === null) {
        child.stdin.end();
        opts.killProcessGroup(child, "SIGTERM");
        killTimer = setTimeout(() => opts.killProcessGroup(child, "SIGKILL"), 1500);
        killTimer.unref();
      }
      opts.onSpawn?.(undefined);
      resolve({
        ok: !error, error, reply: reply.trim(), sessionId: error ? undefined : sessionId,
        unconfirmed: !readOnly && dispatched && !completed,
      });
    }
    function send(message: Fields) {
      if (!settled) child.stdin.write(JSON.stringify(message) + "\n");
    }
    function onResponse(id: unknown, result: Fields) {
      if (id === 1) {
        const session = fields(result.session);
        const sid = session.sessionId;
        if (typeof sid !== "string" || !SESSION_ID.test(sid) ||
            (opts.sessionId && sid !== opts.sessionId) ||
            fields(session.workspace).workspaceKey !== opts.cwd) return finish(PROTOCOL_ERROR);
        sessionId = sid;
        // Only the engine may resolve a default. Do not inspect provider files,
        // construct an account identity, or select the first billable candidate.
        const model = fields(fields(result.settings).model);
        const current = fields(model.current);
        if (typeof current.providerId !== "string" || !current.providerId ||
            typeof current.modelId !== "string" || !current.modelId ||
            !Array.isArray(model.available) || !model.available.some(option => {
              const ref = fields(fields(option).ref);
              return ref.providerId === current.providerId && ref.modelId === current.modelId;
            })) return finish(MODEL_ERROR);
        const reasoningLevel = fields(current.options).reasoningLevel;
        modelSelection = { providerId: current.providerId, modelId: current.modelId,
          ...(typeof reasoningLevel === "string" ? { options: { reasoningLevel } } : {}) };
        return send({ id: 2, method: "v4/conversation/subscribe", params: {
          topic: "conversation/" + sid, connectionId: clientId, clientMode: "desktop-continuous",
        } });
      }
      if (id === 2) {
        const ack = fields(result.ack);
        if (ack.mode !== "snapshot" || typeof ack.subscriptionId !== "string" || !ack.subscriptionId)
          return finish(PROTOCOL_ERROR);
        subscription = ack.subscriptionId;
        return;
      }
      if (id !== 3 || result.commandId !== commandId || result.status !== "accepted" ||
          fields(result.result).delivery !== "startNow") return finish(failure(result));
      accepted = true;
    }

    function onFrame(params: Fields) {
      if (params.topic !== "conversation/" + sessionId || params.subscriptionId !== subscription) return;
      const frame = decodeFrame(params);
      if (!frame) return;
      const payload = fields(frame.payload);
      if (frame.topic !== params.topic ||
          frame.subscriptionId !== subscription || typeof frame.toSeq !== "number")
        return finish(PROTOCOL_ERROR);
      if (sequence < 0) {
        const snapshot = fields(payload.snapshot);
        if (payload.kind !== "snapshot" || snapshot.sessionId !== sessionId ||
            snapshot.seq !== frame.toSeq) return finish(PROTOCOL_ERROR);
        const routing = fields(snapshot.inputRouting);
        if (routing.mode && routing.mode !== "startNow")
          return finish("ZCode 会话还有待处理的任务，请等任务结束后再试");
        sequence = frame.toSeq;
        opts.onInput?.({
          model: String(modelSelection.modelId), resumed: Boolean(opts.sessionId),
          messages: [{role:"user", content:text}],
        });
        dispatched = true;
        return send({ id: 3, method: "v4/command", params: {
          clientId, commandId, issuedAt: Date.now(), sessionId, type: "sendText",
          payload: { text, modelSelection, mode: readOnly ? "build" : "edit", planEnabled: readOnly },
        } });
      }
      if (frame.toSeq <= sequence) return;
      if (frame.fromSeq !== sequence || !Array.isArray(payload.deltas)) return finish(PROTOCOL_ERROR);
      sequence = frame.toSeq;
      let error: unknown;
      for (const raw of payload.deltas) {
        const delta = fields(raw);
        if (delta.op === "state.updated") {
          const patch = fields(delta.patch);
          const control = fields(patch.control);
          if (control.lastError) error = control.lastError;
          if (Array.isArray(patch.pendingInteractions) && patch.pendingInteractions.length)
            return finish(INTERACTION_ERROR);
        }
        if (delta.op === "row.removed" && typeof delta.fromRowId === "number") {
          for (const id of rows.keys()) if (id >= delta.fromRowId) rows.delete(id);
        }
        if (delta.op === "row.delta" && typeof delta.rowId === "number" &&
            rows.has(delta.rowId) && typeof delta.append === "string")
          rows.set(delta.rowId, rows.get(delta.rowId) + delta.append);
        if (delta.op !== "row.appended" && delta.op !== "row.upserted") continue;
        const row = fields(delta.row);
        if (row.kind === "turnHeader" && row.sourceCommandId === commandId &&
            typeof row.turnId === "string") {
          turnId = row.turnId;
          if (row.state === "completedSuccess") completed = true;
          if (row.state === "failed" || row.state === "completedInterrupted") error = row;
        }
        if (!turnId || row.turnId !== turnId) continue;
        if (row.kind === "assistantText" && typeof row.rowId === "number") {
          if (row.visibility === "visible" && typeof row.text === "string") rows.set(row.rowId, row.text);
          else rows.delete(row.rowId);
        }
        if (row.status === "pendingApproval") return finish(INTERACTION_ERROR);
      }
      if (error) return finish(failure(error));
      const next = Array.from(rows.values()).join("\n\n");
      if (next.length > LIMIT) return finish(PROTOCOL_ERROR);
      if (next !== reply) {
        reply = next;
        opts.onDelta?.(reply);
      }
    }
    function receive(message: Fields) {
      if (typeof message.method === "string" && message.id !== undefined) {
        if (message.method === "session/requestRuntimePreferences")
          return send({ id: message.id, result: {
            nativeSearchEnhancementsEnabled: false, askUserQuestionAutoResolutionEnabled: false,
          } });
        if (message.method === "interaction/requestPermission") return finish(INTERACTION_ERROR);
        return send({ id: message.id, error: { code: -32601, message: "Unsupported" } });
      }
      if (message.error) return finish(failure(message.error));
      if (message.id !== undefined) onResponse(message.id, fields(message.result));
      if (message.method === "v4/conversation/frame") onFrame(fields(message.params));
      if (accepted && completed) finish(reply.trim() ? "" : "ZCode 未返回可见回复");
    }
    child.stdin.on("error", () => finish(PROTOCOL_ERROR));
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      if (settled) return;
      idle.refresh();
      buffer += chunk;
      if (buffer.length > LIMIT) return finish(PROTOCOL_ERROR);
      let end: number;
      while (!settled && (end = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        if (!line) continue;
        try { receive(fields(JSON.parse(line))); }
        catch { return finish(PROTOCOL_ERROR); }
      }
    });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => { stderr = (stderr + chunk).slice(-4096); });
    child.on("error", () => finish("无法启动 ZCode 桌面引擎，请检查应用安装"));
    child.on("close", () => {
      if (killTimer) clearTimeout(killTimer);
      finish(failure(stderr));
    });
    opts.signal.addEventListener("abort", cancel, { once: true });
    opts.onSpawn?.(child);
    if (opts.signal.aborted) return cancel();
    send(opts.sessionId
      ? { id: 1, method: "session/resume", params: { ...start, sessionId: opts.sessionId } }
      : { id: 1, method: "session/create", params: { ...start, mode: readOnly ? "build" : "edit",
          persistence: "deferred", titleGenerationEnabled: false } });
  });
}

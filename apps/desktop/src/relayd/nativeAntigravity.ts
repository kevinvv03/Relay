import { execFileSync } from "node:child_process";
import { clippedContent, completeTurn } from "./antigravityTranscript.js";
import type { InputRecorder } from "./agentInput.js";
import { automatic, beginAutomatic, ensureProject, waitForPrivate } from "./antigravityAuto.js";
import { createHash, randomBytes } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import {
  agentApi,
  antigravityModelArgs,
  conversationIdPattern,
  perform,
  workspaceUri,
  type Channel,
} from "./antigravitySidecar.js";
import {
  inspectScope,
  projectConnected,
  pinSessions,
  sidecarChannel,
  type ScopeStatus,
} from "./antigravityConnections.js";
import {
  chmodSync,
  existsSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

import { ensureDataDir, type Data } from "./db.js";
import { findBinary, isDesktopAppRunning, readPlistVersion } from "./nativeCodex.js";

const CANCEL_REGISTRY_NAME = "antigravity_cancel.json";

export function findAntigravityApp(): { path: string | null; version: string } {
  for (const candidate of [
    "/Applications/Antigravity.app",
    join(homedir(), "Applications/Antigravity.app"),
  ]) {
    if (existsSync(candidate)) {
      return { path: candidate, version: readPlistVersion(candidate) };
    }
  }
  return { path: null, version: "" };
}

export function resolveAgentApi(): string | null {
  return findBinary("agentapi", [join(homedir(), ".gemini/antigravity/bin")]);
}

export function transcriptPath(conversationId: string): string {
  return join(
    homedir(),
    ".gemini/antigravity/brain",
    conversationId.trim(),
    ".system_generated/logs/transcript.jsonl",
  );
}

export function setCancelMarker(
  dataDir: string,
  conversationId: string,
  runId: string,
  reason = "Relay 已终止本轮任务",
  promptText = "",
): void {
  ensureDataDir(dataDir);
  const path = join(dataDir, CANCEL_REGISTRY_NAME);
  let registry: { cancelled: Record<string, unknown> } = { cancelled: {} };
  if (existsSync(path)) {
    try {
      const parsed = JSON.parse(readFileSync(path, "utf8")) as {
        cancelled?: Record<string, unknown>;
      };
      if (parsed.cancelled && typeof parsed.cancelled === "object") {
        registry = { cancelled: parsed.cancelled };
      }
    } catch {
      /* reset corrupt file */
    }
  }
  registry.cancelled[conversationId.trim().toLowerCase()] = {
    runId,
    reason,
    prompt: promptText.trim(),
    updatedAt: Date.now() / 1000,
  };
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, JSON.stringify(registry, null, 2), { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, path);
}

export function clearCancelMarker(
  dataDir: string,
  conversationId: string,
  runId = "",
): void {
  const path = join(dataDir, CANCEL_REGISTRY_NAME);
  if (!existsSync(path)) return;
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as {
      cancelled?: Record<string, Data>;
    };
    const key = conversationId.trim().toLowerCase();
    const entry = parsed.cancelled?.[key];
    if (!entry) return;
    if (runId && entry.runId !== runId) return;
    delete parsed.cancelled![key];
    const tmp = `${path}.tmp`;
    writeFileSync(tmp, JSON.stringify(parsed, null, 2), { mode: 0o600 });
    renameSync(tmp, path);
  } catch {
    /* ignore */
  }
}

function launchHost() {
  const { path } = findAntigravityApp();
  if (!path) throw Error("请先安装 Antigravity 桌面应用。");
  if (!isDesktopAppRunning(path)) {
    try {
      execFileSync("/usr/bin/open", ["-g", path], { timeout: 8000, stdio: "ignore" });
    } catch {
      throw Error("无法启动 Antigravity，请打开应用并登录后重试。");
    }
  }
}

export async function connectAntigravity(dataDir: string) {
  if (process.env.ANTIGRAVITY_LS_ADDRESS?.trim() && resolveAgentApi())
    return { ready: true, automatic: automatic(dataDir), detail: "已通过 Antigravity 直接连接。" };
  launchHost();
  return beginAutomatic(dataDir);
}

export async function inspectAntigravityDesktop(
  dataDir: string,
): Promise<Data> {
  const { path, version } = findAntigravityApp();
  const api = resolveAgentApi();
  const managed = Boolean(api && process.env.ANTIGRAVITY_LS_ADDRESS?.trim());
  const chat = await inspectScope(dataDir, "", true);
  const auto = automatic(dataDir);
  const direct = chat.ready;
  const connected = direct || await projectConnected(dataDir);
  const scope = direct ? auto ? "已连接 · 按需连接项目" : "私聊已连接" : "项目已连接 · 私聊待连接";
  const label = version ? "Antigravity " + version : "Antigravity";
  return {
    status: connected || managed
      ? "available"
      : path || api
        ? "unverified"
        : "unavailable",
    detail: managed
      ? label + " · 宿主直连环境"
      : connected
      ? label + " · " + scope
      : path || api
        ? label + (auto ? " · 请重新连接" : " · 可连接")
        : "未检测到 Antigravity.app",
    endpoint: path ?? api ?? "/Applications/Antigravity.app",
    diagnostics: {
      automatic: auto,
      appInstalled: Boolean(path),
      appPath: path ?? "",
      appVersion: version,
      appRunning: connected || managed || isDesktopAppRunning(path),
      daemonStatus: chat.state,
      directConnected: direct,
      socketState: connected ? "present" : "missing",
      handshakeOk: connected,
      agentapiFound: Boolean(api),
      agentapiPath: api ?? "",
      lsAddressPresent: managed,
    },
  };
}

// A poll must never recreate a manifest the user removed during setup.
export async function checkAntigravityScope(
  dataDir: string, workspace: string, checkOnly: boolean, selection?: string,
): Promise<ScopeStatus> {
  if (process.env.ANTIGRAVITY_LS_ADDRESS?.trim() && resolveAgentApi())
    return { ready: true, detail: "已进入宿主直连环境，发送时核对授权范围。" };
  return { ...await inspectScope(dataDir, workspace, checkOnly, selection), automatic: automatic(dataDir) };
}

async function channel(dataDir: string, workspace: string): Promise<Channel> {
  const binary = process.env.ANTIGRAVITY_LS_ADDRESS?.trim() && resolveAgentApi();
  if (binary) {
    const uri = workspaceUri(workspace);
    return pinSessions(dataDir, "managed", true, async (req, beforeWrite) => {
      beforeWrite?.();
      return perform(agentApi(binary), uri, req);
    });
  }
  return sidecarChannel(dataDir, workspace);
}

export async function bindConversation(
  dataDir: string,
  conversationId: string,
  workspacePath = "",
): Promise<Data> {
  const sid = conversationId.trim().toLowerCase();
  if (!conversationIdPattern.test(sid))
    throw new Error("Antigravity 会话 ID 格式无效");
  const call = await channel(dataDir, workspacePath);
  await call({ op: "metadata", id: sid });
  const uri = workspaceUri(workspacePath);
  return {
    conversationId: sid,
    workspaceUris: uri ? [uri] : [],
    workspaceMismatch: false,
    transcriptPath: transcriptPath(sid),
  };
}

export function readTranscriptSteps(path: string, startLine = 0): Data[] {
  if (!existsSync(path)) return [];
  const raw = readFileSync(path, "utf8");
  const lines = raw.split(/\r?\n/);
  if (raw && !raw.endsWith("\n")) lines.pop();
  const out: Data[] = [];
  for (const line of lines.slice(startLine)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const obj = JSON.parse(trimmed) as unknown;
      if (obj && typeof obj === "object") out.push(obj as Data);
    } catch {
      /* skip invalid */
    }
  }
  return out;
}

export function countCompleteLines(path: string): number {
  if (!existsSync(path)) return 0;
  const raw = readFileSync(path, "utf8");
  const lines = raw.split(/\r?\n/);
  if (raw && !raw.endsWith("\n")) lines.pop();
  return lines.length - (lines.at(-1) === "" ? 1 : 0);
}

function formatAntigravityEvent(step: Data): string {
  const type = String(step.type ?? "").toUpperCase();
  const status = String(step.status ?? "").toUpperCase();
  if (type === "PLANNER_RESPONSE") {
    const content = String(step.content ?? "").trim();
    if (content) return content;
    return "思考中…";
  }
  if (type.includes("THINK")) return "正在深度思考…";
  if (type.includes("RUN_COMMAND") || type.includes("COMMAND")) {
    const cmd = String(step.command ?? step.commandLine ?? "")
      .trim()
      .slice(0, 80);
    return cmd ? `正在执行命令：\`${cmd}\`` : "正在执行命令…";
  }
  if (type.includes("TOOL") || type.includes("MCP")) {
    const name = String(step.toolName ?? step.name ?? "").trim();
    return name ? `正在调用工具：\`${name}\`` : "正在调用工具…";
  }
  if (type.includes("VIEW") || type.includes("READ")) return "正在读取文件…";
  if (type.includes("EDIT") || type.includes("WRITE")) return "正在修改文件…";
  if (type.includes("SEARCH") || type.includes("GREP")) return "正在检索代码…";
  if (type) {
    return status ? `步骤 ${type}（${status}）` : `步骤 ${type}`;
  }
  return "";
}

const hash = (value: string) => createHash("sha256").update(value).digest("hex");

function matchesPrompt(content: unknown, digest: string) {
  if (typeof content !== "string") return false;
  if (hash(content) === digest) return true;
  const start = "<USER_REQUEST>\n";
  const from = content.indexOf(start);
  const end = content.lastIndexOf("\n</USER_REQUEST>");
  return from >= 0 && end > from && hash(content.slice(from + start.length, end)) === digest;
}

// Desktop emits a DONE progress reply while a command is still running.
// Only the host's envelope (never command output) can settle its own task.
function terminalReply(sid: string, steps: Data[]) {
  const last = steps.at(-1);
  if (last?.type !== "PLANNER_RESPONSE" || last.status !== "DONE" ||
      typeof last.content !== "string" || (Array.isArray(last.tool_calls) && last.tool_calls.length))
    return;
  const pending = new Set<string>();
  for (const step of steps) {
    const text = typeof step.content === "string" ? step.content : "";
    if (step.type === "GENERIC" && step.status === "RUNNING") {
      const id = text.match(/^Tool is running as a background task with task id: (\S+)$/m)?.[1];
      if (!id || !id.startsWith(sid + "/task-") || !/^\d+$/.test(id.slice(sid.length + 6)))
        return;
      pending.add(id);
    }
    if (step.type === "SYSTEM_MESSAGE" && step.source === "SYSTEM" && step.status === "DONE") {
      const envelope = text.split("\n").find(line => line.startsWith("[Message] "));
      // A tool cancellation settles that task, not the turn. Only the
      // first host envelope is authoritative. Later lines are tool output.
      const completed = envelope?.match(
        /^\[Message\] timestamp=\S+ sender=(\S+) priority=\S+ content=Task id "([^"]+)" (?:finished|was canceled) with result:\r?$/,
      );
      if (completed && completed[1] === completed[2]) pending.delete(completed[1]);
    }
  }
  const reply = last.content.trim();
  if (pending.size || !reply) return;
  return { reply, truncated: clippedContent(last) };
}

// Keep the compact log authoritative for activity, tool completion and the
// number of inputs. Recover text only once a specific terminal step exists.
function checkedTurn(sid:string,steps:Data[],input:Data,digest:string) {
  const partial = clippedContent(input);
  if (!partial && !matchesPrompt(input.content,digest)) return {conflict:true};
  const result = terminalReply(sid,steps);
  if (!result || (!partial && !result.truncated)) return {result};
  // Older logs may signal clipping without a step ID or an omission marker.
  // There is no way to corroborate those excerpts, even after a later flush.
  const last = steps.at(-1)!;
  if (!partial && (!Number.isSafeInteger(input.step_index) || !Number.isSafeInteger(last.step_index) ||
      !/\n<truncated [1-9]\d* bytes>\n/.test(String(last.content)))) return {result};
  const full = completeTurn(transcriptPath(sid),steps);
  if (!full) return {incomplete:true,result:partial ? undefined : result};
  if (!matchesPrompt(full.input,digest)) return {conflict:true};
  return {result:{reply:full.reply,truncated:false}};
}

// A late reply is evidence for a human reconciliation, never a second completion.
export function observeAntigravityTurn(sid: string, offset: number, digest: string) {
  if (!conversationIdPattern.test(sid) || !Number.isSafeInteger(offset) || offset < 0)
    return "unknown";
  try {
    const steps = readTranscriptSteps(transcriptPath(sid), offset);
    const inputs = steps.filter(s => s.type === "USER_INPUT");
    if (!inputs.length) return "unknown";
    if (inputs.length !== 1) return "conflict";
    const {conflict,result,incomplete} = checkedTurn(sid,steps,inputs[0],digest);
    if (conflict) return "conflict";
    if (incomplete && !result) return "unknown";
    return !result ? "pending" : result.truncated ? "truncated" : "reply";
  } catch {
    return "unknown";
  }
}

class ReplyTimeout extends Error {}
// A timeout in the nonce exchange precedes the only task send.
class BootstrapTimeout extends Error {}

type Turn = {
  dataDir: string;
  runId: string;
  conversationId: string;
  workspacePath: string;
  title: string;
  model?: string;
  prompt: string;
  signal: AbortSignal;
  sourceProject?: string;
  desktopProject?: string;
  beforeSend?: (sid: string, offset: number, digest: string) => void;
  onConversationCreated?: (sid: string) => void;
  onInput?: InputRecorder;
  onDispatched?: () => void;
  onDelta?: (text: string) => void;
  idleTimeoutMs?: number;
  maxTimeoutMs?: number;
};

async function openForTurn(opts: Turn) {
  const { dataDir, workspacePath, runId } = opts;
  if (automatic(dataDir) && !(process.env.ANTIGRAVITY_LS_ADDRESS?.trim() && resolveAgentApi())) {
    if (!workspacePath) {
      await waitForPrivate(dataDir, opts.signal, launchHost);
    } else if (opts.desktopProject) {
      opts.onDelta?.(opts.sourceProject ? "正在连接本次修复工作区…" : "正在连接当前项目…");
      launchHost();
      await ensureProject(dataDir, workspacePath, opts.desktopProject, runId, !!opts.sourceProject, opts.signal);
    }
    return channel(dataDir, workspacePath);
  }
  try {
    return await channel(dataDir, workspacePath);
  } catch (error) {
    // A repair tree is created only after the task starts. Never borrow the source project's grant.
    if (
      !opts.sourceProject ||
      !/^[a-zA-Z0-9_-]+$/.test(runId) ||
      resolve(dataDir, "worktrees", runId) !== resolve(workspacePath)
    )
      throw error;
    await channel(dataDir, opts.sourceProject);
    opts.signal.throwIfAborted();
    const setup = await inspectScope(dataDir, workspacePath, false);
    opts.onDelta?.("独立工作树需要单独授权。" + setup.detail);
    const end = Date.now() + 120000;
    while (Date.now() < end) {
      await delay(1000, undefined, { signal: opts.signal });
      try {
        return await channel(dataDir, workspacePath);
      } catch {
        /* Await activation of this exact workspace. */
      }
    }
    throw new Error("等待工作树授权超时。" + setup.detail, { cause: error });
  }
}

async function waitForReply(
  opts: Turn,
  sid: string,
  offset: number,
  input: string,
  check?: { marker: string; retryAt: number; deadline: number },
) {
  const marker = check?.marker;
  const path = transcriptPath(sid);
  const idle = opts.idleTimeoutMs ?? 180000;
  const started = Date.now();
  const expected = hash(input);
  let warned = false;
  let progressShown = false;
  let incompleteSince = 0;
  let activity = started,
    count = 0,
    previous = "";
  const events: string[] = [];
  const deadline = check?.deadline ?? started + (opts.maxTimeoutMs ?? 1800000);
  let observed = false;
  while (Date.now() < deadline) {
    opts.signal.throwIfAborted();
    const steps = readTranscriptSteps(path, offset);
    if (check) {
      // Once the host records activity, keep waiting for this same check until the deadline.
      observed ||= steps.length > 0;
      if (!observed && Date.now() >= check.retryAt) throw new ReplyTimeout("Antigravity 尚未接收连接检查");
    }
    const tail = steps.at(-1);
    const signature = [
      steps.length,
      tail?.type,
      tail?.status,
      tail?.content,
    ].join("|");
    if (signature !== previous) {
      previous = signature;
      activity = Date.now();
      warned = false;
      for (const step of steps.slice(count)) {
        if (step.type === "PLANNER_RESPONSE" || step.type === "USER_INPUT")
          continue;
        const text = formatAntigravityEvent(step);
        if (text && text !== events.at(-1)) events.push(text);
      }
      count = steps.length;
      if (!marker && events.length)
        opts.onDelta?.("正在思考与执行中…\n\n" + events.slice(-6).join("\n"));
    }
    const inputs = steps.filter((s) => s.type === "USER_INPUT");
    if (inputs.length > 1) throw new Error("会话有其他输入，请核对执行结果");
    if (inputs.length) {
      if (marker) {
        if (!String(inputs[0].content ?? "").includes(marker)) throw Error("Antigravity 会话初始化未确认");
        const result = terminalReply(sid,steps);
        if (result) {
          if (result.truncated || result.reply !== marker) throw Error("Antigravity 会话初始化未确认");
          return result;
        }
      } else {
        const {conflict,incomplete,result} = checkedTurn(sid,steps,inputs[0],expected);
        if (conflict) throw Error("会话输入与本次任务不一致，请核对执行结果");
        if (incomplete) {
          // The optional complete record can be flushed after the excerpt.
          // Poll the same turn briefly without ever issuing a second send.
          incompleteSince ||= Date.now();
          if (Date.now()-incompleteSince < Math.min(1500,(opts.maxTimeoutMs ?? 1800000)/2)) {
            await delay(250,undefined,{signal:opts.signal});
            continue;
          }
          if (!result) throw Error("Antigravity 的输入记录已截断，无法核对全文，请检查原会话");
        }
        if (result) return result;
      }
    }
    if (!progressShown && Date.now()-started >= 15_000) {
      progressShown=true;
      if (marker) opts.onDelta?.("Antigravity 正在初始化，任务尚未发送…");
      else if (!inputs.length) opts.onDelta?.("任务已发送，正在等待 Antigravity 确认…");
      else if (!events.length) opts.onDelta?.("Antigravity 已接收任务，正在等待回复…");
    }
    if (Date.now() - activity >= idle) {
      if (marker || !inputs.length) throw new ReplyTimeout("Antigravity 未确认接收本轮输入");
      if (!warned) {
        warned = true;
        opts.onDelta?.("Antigravity 已接收任务，暂时没有新进展，仍在等待本轮结果…");
      }
    }
    const until = check && !observed ? check.retryAt : deadline;
    await delay(Math.max(1, Math.min(500, until - Date.now())), undefined, { signal: opts.signal });
  }
  throw new ReplyTimeout("Antigravity 执行超过总时长上限");
}

export async function runAntigravityDesktopTurn(opts: Turn) {
  let sid = opts.conversationId.trim().toLowerCase();
  const resumed = Boolean(sid);
  let attempted = false;
  try {
    opts.signal.throwIfAborted();
    const call = await openForTurn(opts);
    opts.signal.throwIfAborted();
    const model=opts.model;
    if (model && await call({op:"model",model}) !== antigravityModelArgs(model)[0])
      throw Error("请更新 Antigravity 连接后重试，任务尚未发送");
    if (sid) {
      if (!conversationIdPattern.test(sid))
        throw new Error("Antigravity 会话 ID 格式无效");
      await call({ op: "metadata", id: sid });
    } else {
      // A bootstrap contains only a nonce. Allow one fresh probe within
      // the old wait budget, before the sole send. A failed scope check,
      // a bad nonce and cancellation must never trigger a second attempt.
      const allowance = Math.min(opts.idleTimeoutMs ?? 180000,opts.maxTimeoutMs ?? 180000);
      const deadline = Date.now()+allowance;
      for (let attempt=0;attempt<2;attempt++) {
        opts.signal.throwIfAborted();
        const marker=randomBytes(12).toString("hex");
        opts.onDelta?.(attempt ? "尚未发送任务，正在重新连接 Antigravity…" : "正在核对 Antigravity 会话和工作区…");
        const previous=sid;
        sid=await call({op:"create",title:opts.title,marker,model},()=>opts.signal.throwIfAborted());
        if (!conversationIdPattern.test(sid) || sid===previous)
          throw new Error("Antigravity 未返回新的有效会话");
        await call({op:"metadata",id:sid});
        const now = Date.now();
        if (now >= deadline) throw new BootstrapTimeout("Antigravity 初始化超时，任务尚未发送");
        // Reserve time for a second probe only if the first session stays completely silent.
        const retryAt = attempt ? deadline : Math.min(deadline, now + Math.ceil(allowance / 2));
        try {
          await waitForReply(opts, sid, 0, "", { marker, retryAt, deadline });
          break;
        } catch (error) {
          if (!(error instanceof ReplyTimeout)) throw error;
          if (readTranscriptSteps(transcriptPath(sid)).length)
            throw new BootstrapTimeout("Antigravity 收到连接检查后没有回复，任务尚未发送。请在应用中检查模型额度或错误提示。",{cause:error});
          if (attempt || Date.now()>=deadline) throw new BootstrapTimeout("Antigravity 初始化超时，任务尚未发送，请检查应用后重试",{cause:error});
        }
      }
    }
    opts.signal.throwIfAborted();
    let start = 0;
    await call({ op: "send", id: sid, prompt: opts.prompt, model }, () => {
      opts.signal.throwIfAborted();
      start = countCompleteLines(transcriptPath(sid));
      opts.beforeSend?.(sid, start, hash(opts.prompt));
      if (!opts.conversationId) opts.onConversationCreated?.(sid);
      clearCancelMarker(opts.dataDir, sid);
      opts.onInput?.({resumed, messages:[{role:"user",content:opts.prompt}]});
      attempted = true;
    });
    opts.onDispatched?.();
    const { reply, truncated } = await waitForReply(opts, sid, start, opts.prompt);
    await call({ op: "metadata", id: sid });
    opts.signal.throwIfAborted();
    return {
      // The host is done, so releasing the writer is safe. A clipped
      // answer is display evidence only and must never satisfy a handoff.
      ok: !truncated, truncated,
      reply,
      error: truncated ? "Antigravity 仅返回了部分答复，内容已截断。请在原应用核对完整答复，本轮未继续交接。" : "",
      conversationId: sid,
      unconfirmed: false,
    };
  } catch (error) {
    if (attempted && (opts.signal.aborted || error instanceof ReplyTimeout))
      setCancelMarker(
        opts.dataDir,
        sid,
        opts.runId,
        opts.signal.aborted ? "Relay 已终止本轮任务" : "Relay 等待本轮结果超时，请停止执行",
        opts.prompt,
      );
    return {
      ok: false,
      reply: "",
      conversationId: attempted ? sid : "",
      unconfirmed: attempted,
      notSent: !attempted && !opts.signal.aborted && error instanceof BootstrapTimeout,
      error: opts.signal.aborted
        ? "任务已被用户终止"
        : error instanceof Error
          ? error.message
          : "Antigravity 连接中断",
    };
  }
}

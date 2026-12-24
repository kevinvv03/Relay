import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { ensureDataDir, type Data } from "./db.js";
import { findBinary, readPlistVersion } from "./nativeCodex.js";

const UUID_RE = /[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}/i;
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

export function inspectAntigravityDesktop(): Data {
  const { path: appPath, version: appVersion } = findAntigravityApp();
  const agentapi = resolveAgentApi();
  const lsAddress = Boolean((process.env.ANTIGRAVITY_LS_ADDRESS ?? "").trim());
  const diagnostics: Data = {
    appInstalled: appPath !== null,
    appPath: appPath ?? "",
    appVersion,
    appRunning: lsAddress,
    socketState: agentapi && lsAddress ? "present" : "missing",
    handshakeOk: Boolean(agentapi && lsAddress),
    agentapiFound: Boolean(agentapi),
    agentapiPath: agentapi ?? "",
    lsAddressPresent: lsAddress,
  };
  if (!appPath && !agentapi) {
    return {
      status: "unavailable",
      detail: "未检测到 Antigravity.app 或 agentapi",
      endpoint: "/Applications/Antigravity.app",
      diagnostics,
    };
  }
  const label = appVersion ? `Antigravity ${appVersion}` : "Antigravity.app";
  if (!agentapi) {
    return {
      status: "unavailable",
      detail: `${label} 已安装，未找到 agentapi`,
      endpoint: appPath ?? "/Applications/Antigravity.app",
      diagnostics,
    };
  }
  if (!lsAddress) {
    return {
      status: "needs_login",
      detail: `${label} · 需在 Sidecar 环境中提供 ANTIGRAVITY_LS_ADDRESS`,
      endpoint: appPath ?? agentapi,
      diagnostics,
    };
  }
  return {
    status: "available",
    detail: `${label} · Sidecar agentapi 就绪`,
    endpoint: appPath ?? agentapi,
    diagnostics,
  };
}

function runAgentApi(
  agentapi: string,
  args: string[],
  timeoutMs = 40000,
  cwd?: string,
): { ok: boolean; stdout: string; error: string } {
  // Pass cwd when available in case future Antigravity versions honor it
  // for default workspace selection (no-op on current agentapi).
  const spawnCwd = cwd && existsSync(cwd) ? cwd : undefined;
  const res = spawnSync(agentapi, args, {
    cwd: spawnCwd,
    stdio: ["ignore", "pipe", "pipe"],
    encoding: "utf8",
    timeout: timeoutMs,
  });
  if (res.error) {
    return { ok: false, stdout: "", error: res.error.message };
  }
  if (res.status !== 0) {
    return {
      ok: false,
      stdout: res.stdout ?? "",
      error: (res.stderr || res.stdout || `exit ${res.status}`).trim().slice(-500),
    };
  }
  return { ok: true, stdout: res.stdout ?? "", error: "" };
}

export function formatWorkspaceMismatchError(
  sessionWorkspace: string,
  groupWorkspace: string,
): string {
  return [
    `Antigravity 会话目录与群聊目录不一致，已阻止写入以防止误改其他仓库。`,
    `会话目录：${sessionWorkspace}`,
    `群聊目录：${groupWorkspace}`,
    `原因：当前 Antigravity agentapi new-conversation 不支持 --workspace 参数，新建会话会默认继承宿主窗口目录。`,
    `可选方案：① 在目标项目窗口打开 Antigravity 会话并将 UUID 填入成员 Session ID；② 将该写代码角色切换为 Codex 原生应用 / Codex CLI；③ 仅在只读评审或普通对话模式下使用。`,
  ].join("\n");
}

/**
 * Bind and validate an existing Antigravity Sidecar conversation ID.
 *
 * Upstream limitation: `agentapi new-conversation` only accepts --model,
 * --title, and --profile (no --workspace / --cwd flag), so auto-created
 * sessions inherit the host Antigravity window's workspace URI.
 *
 * Safety policy:
 * - For write turns (`requireWorkspaceMatch: true`, default), strictly reject
 *   mismatched workspace URIs so code edits cannot land in the wrong repository.
 * - For read-only / chat turns (`requireWorkspaceMatch: false`), allow session
 *   reuse and report `workspaceMismatch: true` so the caller can guide the model
 *   with the explicit target directory path.
 */
export function bindConversation(
  conversationId: string,
  workspacePath = "",
  opts: { requireWorkspaceMatch?: boolean } = {},
): Data {
  const requireWorkspaceMatch = opts.requireWorkspaceMatch ?? true;
  const match = UUID_RE.exec(conversationId.trim());
  if (!match || match[0].toLowerCase() !== conversationId.trim().toLowerCase()) {
    throw new Error("Antigravity 会话 ID 格式无效（需为 UUID）");
  }
  const sid = match[0].toLowerCase();
  const agentapi = resolveAgentApi();
  if (!agentapi) throw new Error("未找到 agentapi 可执行文件");
  if (!(process.env.ANTIGRAVITY_LS_ADDRESS ?? "").trim()) {
    throw new Error("缺少 ANTIGRAVITY_LS_ADDRESS");
  }
  const api = runAgentApi(agentapi, ["get-conversation-metadata", sid]);
  if (!api.ok) throw new Error(`无法读取会话元数据：${api.error}`);
  const parsed = JSON.parse(api.stdout) as {
    response?: {
      conversationMetadata?: {
        metadata?: { rootConversationId?: string; workspaceUris?: string[] };
      };
    };
  };
  const meta = parsed.response?.conversationMetadata?.metadata;
  if (!meta) throw new Error("会话元数据格式异常");
  if (String(meta.rootConversationId ?? "").toLowerCase() !== sid) {
    throw new Error("会话 ID 不匹配");
  }
  const workspaceUris = Array.isArray(meta.workspaceUris)
    ? meta.workspaceUris.map(String)
    : [];
  let workspaceMismatch = false;
  if (workspacePath.trim()) {
    const uri = pathToFileURL(resolve(workspacePath.trim())).href;
    if (workspaceUris.length > 0 && !workspaceUris.includes(uri)) {
      workspaceMismatch = true;
      if (requireWorkspaceMatch) {
        throw new Error(
          formatWorkspaceMismatchError(workspaceUris[0] ?? "", uri),
        );
      }
    }
  }
  return {
    conversationId: sid,
    workspaceUris,
    workspaceMismatch,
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
  return lines.filter(Boolean).length;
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
    const cmd = String(step.command ?? step.commandLine ?? "").trim().slice(0, 80);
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

export async function runAntigravityDesktopTurn(opts: {
  dataDir: string;
  runId: string;
  conversationId: string;
  workspacePath: string;
  title: string;
  prompt: string;
  signal: AbortSignal;
  requireWorkspaceMatch?: boolean;
  onConversationCreated?: (sid: string) => void;
  onDelta?: (text: string) => void;
  timeoutMs?: number;
  idleTimeoutMs?: number;
  maxTimeoutMs?: number;
}): Promise<{ ok: boolean; reply: string; error: string; conversationId: string }> {
  const requireWorkspaceMatch = opts.requireWorkspaceMatch ?? true;
  const agentapi = resolveAgentApi();
  if (!agentapi) {
    return { ok: false, reply: "", error: "未找到 agentapi", conversationId: opts.conversationId };
  }
  if (!(process.env.ANTIGRAVITY_LS_ADDRESS ?? "").trim()) {
    return {
      ok: false,
      reply: "",
      error: "缺少 ANTIGRAVITY_LS_ADDRESS（请在 Sidecar 环境中运行）",
      conversationId: opts.conversationId,
    };
  }
  let sid = opts.conversationId.trim();
  let startLine = 0;
  if (sid) {
    try {
      const bound = bindConversation(sid, opts.workspacePath, {
        requireWorkspaceMatch,
      });
      sid = String(bound.conversationId);
    } catch (err) {
      return {
        ok: false,
        reply: "",
        error: err instanceof Error ? err.message : String(err),
        conversationId: sid,
      };
    }
    startLine = countCompleteLines(transcriptPath(sid));
    clearCancelMarker(opts.dataDir, sid);
    const sent = runAgentApi(
      agentapi,
      ["send-message", `--title=${opts.title}`, sid, opts.prompt],
      40000,
      opts.workspacePath,
    );
    if (!sent.ok) {
      return { ok: false, reply: "", error: `send-message 失败：${sent.error}`, conversationId: sid };
    }
  } else {
    const created = runAgentApi(
      agentapi,
      ["new-conversation", `--title=${opts.title}`, opts.prompt],
      40000,
      opts.workspacePath,
    );
    if (!created.ok) {
      return { ok: false, reply: "", error: `new-conversation 失败：${created.error}`, conversationId: "" };
    }
    const match = UUID_RE.exec(created.stdout);
    if (!match) {
      return { ok: false, reply: "", error: "未返回有效会话 UUID", conversationId: "" };
    }
    sid = match[0].toLowerCase();
    // Immediately verify workspace before persisting the new session_id so
    // write turns never poison group_members with a mismatched session.
    try {
      bindConversation(sid, opts.workspacePath, { requireWorkspaceMatch });
    } catch (err) {
      setCancelMarker(opts.dataDir, sid, opts.runId, "会话目录不匹配，已终止", opts.prompt);
      return {
        ok: false,
        reply: "",
        error: err instanceof Error ? err.message : String(err),
        conversationId: "",
      };
    }
    opts.onConversationCreated?.(sid);
  }

  const tpath = transcriptPath(sid);
  const idleTimeoutMs = opts.idleTimeoutMs ?? opts.timeoutMs ?? 180_000;
  const maxTimeoutMs = opts.maxTimeoutMs ?? Math.max(idleTimeoutMs * 10, 1_800_000);
  const startedAt = Date.now();
  let lastActivityAt = startedAt;
  let lastProbeAt = startedAt;
  let lastFileSig = "";
  let lastStepCount = 0;
  let lastProgressText = "";
  const events: string[] = [];

  while (Date.now() - startedAt < maxTimeoutMs) {
    if (opts.signal.aborted) {
      setCancelMarker(opts.dataDir, sid, opts.runId, "Relay 已终止本轮任务", opts.prompt);
      return { ok: false, reply: "", error: "任务已被用户终止", conversationId: sid };
    }

    // 1. Check transcript file mtime/size changes for liveness.
    if (existsSync(tpath)) {
      try {
        const st = statSync(tpath);
        const sig = `${st.size}:${st.mtimeMs}`;
        if (sig !== lastFileSig) {
          lastFileSig = sig;
          lastActivityAt = Date.now();
        }
      } catch {
        /* ignore transient stat errors */
      }
    }

    // 2. Read new transcript steps and stream progress events into Relay.
    const steps = readTranscriptSteps(tpath, startLine);
    if (steps.length > lastStepCount) {
      lastActivityAt = Date.now();
      for (const step of steps.slice(lastStepCount)) {
        const label = formatAntigravityEvent(step);
        if (label && label !== lastProgressText) {
          lastProgressText = label;
          if (String(step?.type ?? "").toUpperCase() !== "PLANNER_RESPONSE") {
            events.push(`- ${label}`);
            if (events.length > 6) events.shift();
          }
        }
      }
      lastStepCount = steps.length;
      if (opts.onDelta && events.length > 0) {
        opts.onDelta(`正在思考与执行中…\n\n${events.join("\n")}`);
      }
    }

    // 3. Check for final planner response.
    for (let i = steps.length - 1; i >= 0; i--) {
      const step = steps[i];
      if (String(step?.type ?? "").toUpperCase() === "PLANNER_RESPONSE") {
        const content = String(step?.content ?? "").trim();
        if (content) return { ok: true, reply: content, error: "", conversationId: sid };
      }
    }

    // 4. Official liveness probe via agentapi get-conversation-metadata when idle > 45s.
    const now = Date.now();
    if (now - lastActivityAt > 45_000 && now - lastProbeAt > 30_000) {
      lastProbeAt = now;
      const probe = runAgentApi(agentapi, ["get-conversation-metadata", sid], 10_000);
      if (probe.ok) {
        lastActivityAt = Date.now();
        if (opts.onDelta && events.length === 0) {
          opts.onDelta("Antigravity 仍在思考中（会话检活正常）…");
        }
      }
    }

    // 5. Only fail on true inactivity past idleTimeoutMs.
    if (Date.now() - lastActivityAt >= idleTimeoutMs) {
      return {
        ok: false,
        reply: "",
        error: `Antigravity 执行空闲超时（连续 ${Math.round(idleTimeoutMs / 1000)} 秒无新事件且检活无响应）`,
        conversationId: sid,
      };
    }

    await new Promise((r) => setTimeout(r, 1000));
  }
  return {
    ok: false,
    reply: "",
    error: `Antigravity 执行超过总时长上限（${Math.round(maxTimeoutMs / 60000)} 分钟）`,
    conversationId: sid,
  };
}

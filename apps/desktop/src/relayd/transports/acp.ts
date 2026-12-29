import type { InputRecorder } from "../agentInput.js";
import { RELAY_VERSION } from "../version.js";
import { spawn, type ChildProcess } from "node:child_process";
import { JsonRpcStreamClient } from "./jsonrpc.js";

const DEFAULT_IDLE_TIMEOUT_MS = 180_000;
const DEFAULT_MAX_TIMEOUT_MS = 900_000;
const MAX_BUFFER_BYTES = 2 * 1024 * 1024;
const MAX_UNKNOWN_TYPES = 32;

export interface AcpCapabilities {
  loadSession: boolean;
  resumeSession?: boolean;
  promptCapabilities?: Record<string, unknown>;
  mcpCapabilities?: Record<string, unknown>;
}

export interface AcpAgentInfo {
  name: string;
  version: string;
}

export interface AcpSessionOptions {
  command: string;
  args: string[];
  /** Host-specific constraints for a bundled ACP server. */
  profile?: {
    env: Record<string, string>;
    sessionId: RegExp;
    selectModel: (configOptions: unknown) => string | undefined;
  };
  cwd?: string;
  prompt: string;
  sessionId?: string;
  readOnly?: boolean;
  signal: AbortSignal;
  onInput?: InputRecorder;
  onDelta?: (text: string) => void;
  onSpawn?: (proc: ChildProcess | undefined) => void;
  idleTimeoutMs?: number;
  maxTimeoutMs?: number;
  timeoutMs?: number;
}

export interface AcpSessionResult {
  unconfirmed?: boolean;
  /** A local deadline expired during session/prompt, independent of host error text. */
  promptTimedOut?: true;
  ok: boolean;
  reply: string;
  error: string;
  sessionId: string;
  capabilities: AcpCapabilities;
  agentInfo?: AcpAgentInfo;
  unknownUpdateTypes: string[];
}

export interface AcpProbeResult {
  status: "available" | "unavailable";
  detail: string;
  protocolVersion?: number;
  agentInfo?: AcpAgentInfo;
  capabilities?: AcpCapabilities;
}

interface AcpPermissionOption {
  optionId?: string;
  kind?: string;
}

function buildSanitizedEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  // Never leak relayd's own ELECTRON_RUN_AS_NODE=1 into external ACP agents.
  delete env.ELECTRON_RUN_AS_NODE;
  const rawNoProxy = env.NO_PROXY || env.no_proxy || "";
  const entries = rawNoProxy
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  for (const host of ["127.0.0.1", "localhost"]) {
    if (!entries.includes(host)) entries.push(host);
  }
  const value = entries.join(",");
  env.NO_PROXY = value;
  env.no_proxy = value;
  return env;
}

function appendTail(current: string, chunk: string, limit = MAX_BUFFER_BYTES): string {
  const next = current + chunk;
  return next.length > limit ? next.slice(next.length - limit) : next;
}

function killProcessGroup(proc: ChildProcess, signal: NodeJS.Signals): void {
  if (!proc.pid) return;
  try {
    process.kill(-proc.pid, signal);
  } catch {
    try {
      proc.kill(signal);
    } catch {
      /* process already exited */
    }
  }
}

function terminateGracefully(proc: ChildProcess | null): void {
  if (!proc) return;
  killProcessGroup(proc, "SIGTERM");
  const timer = setTimeout(() => {
    killProcessGroup(proc, "SIGKILL");
  }, 1500);
  timer.unref();
}

/**
 * Safely parse an ACP command line without invoking a shell.
 * Supports single/double quoted arguments and rejects empty input.
 */
export function parseAcpCommand(endpoint: string): { command: string; args: string[] } | null {
  const raw = endpoint.trim();
  if (!raw) return null;
  const tokens: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  let escaping = false;

  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]!;
    if (escaping) {
      current += ch;
      escaping = false;
      continue;
    }
    if (ch === "\\" && quote !== "'") {
      escaping = true;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = null;
      else current += ch;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (current) {
        tokens.push(current);
        current = "";
      }
      continue;
    }
    current += ch;
  }
  if (escaping || quote) return null;
  if (current) tokens.push(current);
  if (tokens.length === 0 || !tokens[0] || tokens[0].startsWith("-")) return null;
  return { command: tokens[0], args: tokens.slice(1) };
}

function handlePermissionRequest(
  params: Record<string, unknown>,
  readOnly: boolean,
): Record<string, unknown> {
  const options = Array.isArray(params.options)
    ? (params.options as AcpPermissionOption[])
    : [];
  if (readOnly) {
    const rejectOpt =
      options.find((o) => o?.kind === "reject_once" && typeof o.optionId === "string") ??
      options.find((o) => o?.kind === "reject_always" && typeof o.optionId === "string");
    if (rejectOpt?.optionId) {
      return { outcome: { outcome: "selected", optionId: rejectOpt.optionId } };
    }
    return { outcome: { outcome: "cancelled" } };
  }
  const allowOpt = options.find(
    (o) => o?.kind === "allow_once" && typeof o.optionId === "string",
  );
  if (allowOpt?.optionId) {
    return { outcome: { outcome: "selected", optionId: allowOpt.optionId } };
  }
  return { outcome: { outcome: "cancelled" } };
}

function parseInitCapabilities(init: unknown): {
  protocolVersion: number;
  agentInfo?: AcpAgentInfo;
  capabilities: AcpCapabilities;
} {
  const obj = (init && typeof init === "object" ? init : {}) as {
    protocolVersion?: unknown;
    agentInfo?: { name?: unknown; version?: unknown };
    agentCapabilities?: {
      loadSession?: unknown;
      sessionCapabilities?: { resume?: unknown };
      promptCapabilities?: Record<string, unknown>;
      mcpCapabilities?: Record<string, unknown>;
    };
  };
  const protocolVersion =
    typeof obj.protocolVersion === "number" ? obj.protocolVersion : 1;
  const agentInfo =
    obj.agentInfo && typeof obj.agentInfo.name === "string"
      ? {
          name: obj.agentInfo.name,
          version: typeof obj.agentInfo.version === "string" ? obj.agentInfo.version : "",
        }
      : undefined;
  return {
    protocolVersion,
    agentInfo,
    capabilities: {
      loadSession: Boolean(obj.agentCapabilities?.loadSession),
      resumeSession: Boolean(obj.agentCapabilities?.sessionCapabilities?.resume),
      promptCapabilities: obj.agentCapabilities?.promptCapabilities,
      mcpCapabilities: obj.agentCapabilities?.mcpCapabilities,
    },
  };
}

/**
 * Lightweight ACP initialize handshake probe for connection testing.
 * Negotiates protocol version & capabilities without creating a session.
 */
export async function probeAcpEndpoint(
  endpoint: string,
  timeoutMs = 10_000,
): Promise<AcpProbeResult> {
  const parsed = parseAcpCommand(endpoint);
  if (!parsed) {
    return {
      status: "unavailable",
      detail: `ACP 启动命令无效：${endpoint}`,
    };
  }
  let proc: ChildProcess | null = null;
  let rpc: JsonRpcStreamClient | null = null;
  let stderrTail = "";
  try {
    proc = spawn(parsed.command, parsed.args, {
      detached: true,
      stdio: ["pipe", "pipe", "pipe"],
      env: buildSanitizedEnv(),
    });
    if (!proc.stdout || !proc.stdin) {
      return {
        status: "unavailable",
        detail: "ACP 进程缺少标准输入/输出管道",
      };
    }
    proc.stderr?.setEncoding("utf8");
    proc.stderr?.on("data", (chunk: string) => {
      stderrTail = appendTail(stderrTail, chunk, 16_384);
    });
    const spawnErr = new Promise<never>((_resolve, reject) => {
      proc?.once("error", (err) => reject(err));
    });
    rpc = new JsonRpcStreamClient(proc.stdout, proc.stdin);
    const init = await Promise.race([
      rpc.request(
        "initialize",
        {
          protocolVersion: 1,
          clientInfo: { name: "relay", version: RELAY_VERSION },
          clientCapabilities: {},
        },
        timeoutMs,
      ),
      spawnErr,
    ]);
    const info = parseInitCapabilities(init);
    const name = info.agentInfo
      ? `${info.agentInfo.name}${info.agentInfo.version ? ` ${info.agentInfo.version}` : ""}`
      : parsed.command;
    const caps = [
      `ACP v${info.protocolVersion}`,
      info.capabilities.loadSession ? "loadSession" : "session/new",
    ].join(" · ");
    return {
      status: "available",
      detail: `${name} · ${caps}`,
      protocolVersion: info.protocolVersion,
      agentInfo: info.agentInfo,
      capabilities: info.capabilities,
    };
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    const stderrHint = stderrTail.trim().split("\n").slice(-2).join(" ");
    return {
      status: "unavailable",
      detail: stderrHint
        ? `ACP 握手失败：${reason}（${stderrHint}）`
        : `ACP 握手失败：${reason}`,
    };
  } finally {
    rpc?.close();
    terminateGracefully(proc);
  }
}

/**
 * Standard ACP (Agent Client Protocol) JSON-RPC over stdio transport.
 * Negotiates capabilities on initialize, enforces read-only permission gating,
 * records unknown sessionUpdate types for drift visibility, and cleans up
 * detached process groups cleanly on abort or timeout.
 */
export async function runAcpSession(
  opts: AcpSessionOptions,
): Promise<AcpSessionResult> {
  const idleMs = opts.idleTimeoutMs ?? opts.timeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
  const maxMs = opts.maxTimeoutMs ?? Math.max(idleMs, DEFAULT_MAX_TIMEOUT_MS);
  const readOnly = Boolean(opts.readOnly);
  let proc: ChildProcess | null = null;
  let rpc: JsonRpcStreamClient | null = null;
  let activeSessionId = opts.sessionId ?? "";
  let accumulated = "";
  let stderrTail = "";
  let timedOutReason = "";
  let prompting = false;
  let capabilities: AcpCapabilities = { loadSession: false };
  let agentInfo: AcpAgentInfo | undefined;
  const unknownUpdates = new Set<string>();
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let maxTimer: ReturnType<typeof setTimeout> | undefined;

  if (opts.signal.aborted) {
    return {
      ok: false,
      reply: "",
      error: "任务已被用户终止",
      sessionId: activeSessionId,
      capabilities,
      unknownUpdateTypes: [],
    };
  }

  try {
    proc = spawn(opts.command, opts.args, {
      cwd: opts.cwd,
      detached: true,
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...buildSanitizedEnv(), ...opts.profile?.env },
    });
    opts.onSpawn?.(proc);
    if (!proc.stdout || !proc.stdin) {
      return {
        ok: false,
        reply: "",
        error: "ACP 进程缺少标准输入/输出管道",
        sessionId: activeSessionId,
        capabilities,
        unknownUpdateTypes: [],
      };
    }

    proc.stdin.on("error", () => rpc?.close());
    const resetIdleTimer = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        timedOutReason = `ACP 空闲超过 ${Math.round(idleMs / 1000)} 秒无输出，已终止`;
        terminateGracefully(proc);
        rpc?.close();
      }, idleMs);
      idleTimer.unref();
    };
    resetIdleTimer();

    maxTimer = setTimeout(() => {
      timedOutReason = `ACP 执行超过总时长上限 ${Math.round(maxMs / 1000)} 秒，已终止`;
      terminateGracefully(proc);
      rpc?.close();
    }, maxMs);
    maxTimer.unref();

    proc.stderr?.setEncoding("utf8");
    proc.stderr?.on("data", (chunk: string) => {
      resetIdleTimer();
      stderrTail = appendTail(stderrTail, chunk, 32_768);
    });

    const spawnErr = new Promise<never>((_resolve, reject) => {
      proc?.once("error", (err) => reject(err));
    });

    rpc = new JsonRpcStreamClient(
      proc.stdout,
      proc.stdin,
      (method, params) => {
        resetIdleTimer();
        if (method !== "session/update" || !prompting || (params.sessionId && params.sessionId !== activeSessionId)) return;
        if (opts.profile && params.sessionId !== activeSessionId) return;
        const update = params.update as
          | { sessionUpdate?: string; content?: { type?: string; text?: string } }
          | undefined;
        const kind = update?.sessionUpdate;
        if (
          kind === "agent_message_chunk" &&
          update?.content?.type === "text" &&
          typeof update.content.text === "string"
        ) {
          accumulated = appendTail(accumulated, update.content.text);
          opts.onDelta?.(accumulated);
          return;
        }
        if (
          kind &&
          kind !== "agent_thought_chunk" &&
          kind !== "tool_call" &&
          kind !== "tool_call_update" &&
          kind !== "plan" &&
          kind !== "available_commands_update" &&
          kind !== "current_mode_update" &&
          unknownUpdates.size < MAX_UNKNOWN_TYPES
        ) {
          unknownUpdates.add(String(kind).slice(0, 48));
        }
      },
      (method, params) => {
        resetIdleTimer();
        if (method === "session/request_permission") {
          return handlePermissionRequest(params, readOnly);
        }
        throw new Error(`Unsupported ACP client method: ${method}`);
      },
    );

    const onAbort = () => {
      if (rpc && activeSessionId) {
        rpc.notify("session/cancel", { sessionId: activeSessionId });
      }
      terminateGracefully(proc);
    };
    opts.signal.addEventListener("abort", onAbort, { once: true });

    try {
      const init = await Promise.race([
        rpc.request(
          "initialize",
          {
            protocolVersion: 1,
            clientInfo: { name: "relay", version: RELAY_VERSION },
            clientCapabilities: {},
          },
          15_000,
        ),
        spawnErr,
      ]);
      const parsedInit = parseInitCapabilities(init);
      capabilities = parsedInit.capabilities;
      agentInfo = parsedInit.agentInfo;

      if (opts.profile && (init as {protocolVersion?:unknown})?.protocolVersion !== 1)
        throw new Error("Unsupported ACP version");
      let model: string | undefined;
      let resumed = false;
      if (opts.profile && opts.sessionId) {
        if (!capabilities.resumeSession || !opts.profile.sessionId.test(opts.sessionId))
          throw new Error("Cannot resume ACP session");
        await rpc.request("session/resume", {
          sessionId: opts.sessionId, cwd: opts.cwd || process.cwd(), mcpServers: [],
        }, 15_000);
        resumed = true;
      } else if (opts.sessionId && capabilities.loadSession) {
        await rpc.request(
          "session/load",
          {
            sessionId: opts.sessionId,
            cwd: opts.cwd || process.cwd(),
            mcpServers: [],
          },
          15_000,
        );
        activeSessionId = opts.sessionId;
        resumed = true;
      } else {
        const created = (await rpc.request(
          "session/new",
          {
            cwd: opts.cwd || process.cwd(),
            mcpServers: [],
          },
          15_000,
        )) as { sessionId?: string; configOptions?: unknown };
        activeSessionId = typeof created?.sessionId === "string" ? created.sessionId : "";
        if (opts.profile) {
          if (!opts.profile.sessionId.test(activeSessionId)) throw new Error("Invalid ACP session");
          const value = opts.profile.selectModel(created.configOptions);
          if (value) {
            const selected = await rpc.request("session/set_config_option", {
              sessionId: activeSessionId, configId: "model", value,
            }, 15_000) as { configOptions?: unknown };
            if (!Array.isArray(selected?.configOptions) ||
                !selected.configOptions.some(option => option?.id === "model" && option.currentValue === value))
              throw new Error("Model selection was not confirmed");
            model = value;
          }
        }
      }

      if (!activeSessionId) {
        return {
          ok: false,
          reply: "",
          error: "ACP 未返回有效 sessionId",
          sessionId: "",
          capabilities,
          agentInfo,
          unknownUpdateTypes: Array.from(unknownUpdates),
        };
      }

      if (opts.signal.aborted) throw new Error("Cancelled");
      opts.onInput?.({ model, resumed, messages: [{ role: "user", content: opts.prompt }] });
      prompting = true;
      const completion = await rpc.request(
        "session/prompt",
        {
          sessionId: activeSessionId,
          prompt: [{ type: "text", text: opts.prompt }],
        },
        maxMs,
      ) as {stopReason?:string};
      prompting = false;
      if (!opts.signal.aborted && completion?.stopReason !== "end_turn") {
        return {ok:false,reply:accumulated.trim(),error:"ACP 未完成："+(completion?.stopReason ?? "未知"),
          sessionId:activeSessionId, capabilities, agentInfo, unknownUpdateTypes:Array.from(unknownUpdates)};
      }

      if (opts.signal.aborted) {
        return {
          ok: false,
          reply: accumulated.trim(),
          error: "任务已被用户终止",
          sessionId: activeSessionId,
          capabilities,
          agentInfo,
          unknownUpdateTypes: Array.from(unknownUpdates),
        };
      }
      return {
        ok: true,
        reply: accumulated.trim(),
        error: "",
        sessionId: activeSessionId,
        capabilities,
        agentInfo,
        unknownUpdateTypes: Array.from(unknownUpdates),
      };
    } finally {
      opts.signal.removeEventListener("abort", onAbort);
    }
  } catch (err) {
    const stderrHint = stderrTail.trim().split("\n").slice(-3).join("\n");
    const reason = opts.signal.aborted
      ? "任务已被用户终止"
      : timedOutReason
        ? timedOutReason
        : `ACP 调用失败：${err instanceof Error ? err.message : String(err)}${stderrHint ? `\n${stderrHint}` : ""}`;
    return {
      ok: false,
      reply: accumulated.trim(),
      error: reason,
      unconfirmed: prompting,
      ...(prompting && timedOutReason && !opts.signal.aborted ? {promptTimedOut:true} : {}),
      sessionId: activeSessionId,
      capabilities,
      agentInfo,
      unknownUpdateTypes: Array.from(unknownUpdates),
    };
  } finally {
    if (idleTimer) clearTimeout(idleTimer);
    if (maxTimer) clearTimeout(maxTimer);
    opts.onSpawn?.(undefined);
    rpc?.close();
    terminateGracefully(proc);
  }
}

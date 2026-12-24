import { spawn, type ChildProcess } from "node:child_process";
import { JsonRpcStreamClient } from "./jsonrpc.js";

export interface AcpCapabilities {
  loadSession: boolean;
  promptCapabilities?: Record<string, unknown>;
}

export interface AcpSessionOptions {
  command: string;
  args: string[];
  cwd?: string;
  prompt: string;
  sessionId?: string;
  signal: AbortSignal;
  onDelta?: (text: string) => void;
  timeoutMs?: number;
}

export interface AcpSessionResult {
  ok: boolean;
  reply: string;
  error: string;
  sessionId: string;
  capabilities: AcpCapabilities;
}

/**
 * Standard ACP (Agent Client Protocol) JSON-RPC over stdio transport.
 * Aligned with Phasor's transports/acp.ts and harness-mix's native-acp.js:
 * negotiates capabilities on initialize and never fabricates undeclared features.
 */
export async function runAcpSession(
  opts: AcpSessionOptions,
): Promise<AcpSessionResult> {
  const timeoutMs = opts.timeoutMs ?? 180_000;
  let proc: ChildProcess | null = null;
  let rpc: JsonRpcStreamClient | null = null;
  let activeSessionId = opts.sessionId ?? "";
  let accumulated = "";
  let capabilities: AcpCapabilities = { loadSession: false };

  try {
    proc = spawn(opts.command, opts.args, {
      cwd: opts.cwd,
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env },
    });
    if (!proc.stdout || !proc.stdin) {
      return {
        ok: false,
        reply: "",
        error: "ACP 进程缺少标准输入/输出管道",
        sessionId: activeSessionId,
        capabilities,
      };
    }

    rpc = new JsonRpcStreamClient(proc.stdout, proc.stdin, (method, params) => {
      if (method !== "session/update") return;
      const update = params.update as { sessionUpdate?: string; content?: { type?: string; text?: string } } | undefined;
      if (
        update?.sessionUpdate === "agent_message_chunk" &&
        update.content?.type === "text" &&
        typeof update.content.text === "string"
      ) {
        accumulated += update.content.text;
        opts.onDelta?.(accumulated);
      }
    });

    const onAbort = () => {
      if (rpc && activeSessionId) {
        rpc.notify("session/cancel", { sessionId: activeSessionId });
      }
      proc?.kill("SIGTERM");
    };
    opts.signal.addEventListener("abort", onAbort, { once: true });

    try {
      const init = (await rpc.request("initialize", {
        protocolVersion: 1,
        clientInfo: { name: "relay", version: "0.1.0" },
        clientCapabilities: {},
      }, 15_000)) as { agentCapabilities?: { loadSession?: boolean; promptCapabilities?: Record<string, unknown> } };
      capabilities = {
        loadSession: Boolean(init?.agentCapabilities?.loadSession),
        promptCapabilities: init?.agentCapabilities?.promptCapabilities,
      };

      if (opts.sessionId && capabilities.loadSession) {
        await rpc.request("session/load", {
          sessionId: opts.sessionId,
          cwd: opts.cwd || process.cwd(),
          mcpServers: [],
        }, 15_000);
        activeSessionId = opts.sessionId;
      } else {
        const created = (await rpc.request("session/new", {
          cwd: opts.cwd || process.cwd(),
          mcpServers: [],
        }, 15_000)) as { sessionId?: string };
        activeSessionId = String(created?.sessionId ?? "");
      }

      if (!activeSessionId) {
        return {
          ok: false,
          reply: "",
          error: "ACP 未返回有效 sessionId",
          sessionId: "",
          capabilities,
        };
      }

      await rpc.request(
        "session/prompt",
        {
          sessionId: activeSessionId,
          prompt: [{ type: "text", text: opts.prompt }],
        },
        timeoutMs,
      );

      if (opts.signal.aborted) {
        return {
          ok: false,
          reply: "",
          error: "任务已被用户终止",
          sessionId: activeSessionId,
          capabilities,
        };
      }
      return {
        ok: true,
        reply: accumulated.trim(),
        error: "",
        sessionId: activeSessionId,
        capabilities,
      };
    } finally {
      opts.signal.removeEventListener("abort", onAbort);
    }
  } catch (err) {
    return {
      ok: false,
      reply: "",
      error: opts.signal.aborted
        ? "任务已被用户终止"
        : `ACP 调用失败：${err instanceof Error ? err.message : String(err)}`,
      sessionId: activeSessionId,
      capabilities,
    };
  } finally {
    rpc?.close();
    proc?.kill("SIGTERM");
  }
}

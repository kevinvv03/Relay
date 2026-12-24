import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { AgentRunResult } from "./adapters/types.js";
import type { Data } from "./db.js";
import { findBinary, readPlistVersion } from "./nativeCodex.js";

const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000;
const SESSION_ID_RE = /\b(sess_[a-zA-Z0-9_-]{4,})\b/;

export function findZcodeApp(): { path: string | null; version: string } {
  for (const candidate of [
    "/Applications/ZCode.app",
    join(homedir(), "Applications/ZCode.app"),
  ]) {
    if (existsSync(candidate)) {
      return { path: candidate, version: readPlistVersion(candidate) };
    }
  }
  return { path: null, version: "" };
}

export function resolveZcodeEmbeddedCli(appPath: string | null): string | null {
  if (!appPath) return null;
  const script = join(appPath, "Contents/Resources/glm/zcode.cjs");
  return existsSync(script) ? script : null;
}

export function resolveZcodeInvocation(endpoint: string): {
  command: string;
  baseArgs: string[];
  envExtra?: Record<string, string>;
} | null {
  const target = endpoint.trim();
  if (!target) return null;

  // If endpoint points to a .app bundle, resolve its embedded zcode.cjs script.
  const scriptPath = target.endsWith(".app")
    ? resolveZcodeEmbeddedCli(target)
    : target.endsWith(".cjs") || target.endsWith(".js")
      ? existsSync(target)
        ? target
        : null
      : null;

  if (scriptPath) {
    const nodeBin = findBinary("node");
    if (nodeBin) {
      return { command: nodeBin, baseArgs: [scriptPath] };
    }
    // Inside Electron-hosted relayd, process.execPath can execute JS with ELECTRON_RUN_AS_NODE=1.
    return {
      command: process.execPath,
      baseArgs: [scriptPath],
      envExtra: { ELECTRON_RUN_AS_NODE: "1" },
    };
  }

  const bin = findBinary(target);
  if (!bin) return null;
  return { command: bin, baseArgs: [] };
}

export function probeZcodeCli(endpoint: string): { status: string; detail: string } {
  const inv = resolveZcodeInvocation(endpoint);
  if (!inv) {
    return { status: "unavailable", detail: `未找到 ZCode CLI：${endpoint}` };
  }
  const res = spawnSync(inv.command, [...inv.baseArgs, "--version"], {
    stdio: ["ignore", "pipe", "pipe"],
    encoding: "utf8",
    timeout: 8000,
    env: inv.envExtra ? { ...process.env, ...inv.envExtra } : process.env,
  });
  const line = (res.stdout || res.stderr || "zcode").trim().split("\n")[0] ?? "zcode";
  if (res.status !== 0) {
    return { status: "unavailable", detail: `无法运行：${line}` };
  }
  return { status: "available", detail: `zcode ${line} · 已就绪` };
}

export function inspectZcodeDesktop(customEndpoint?: string): Data {
  const { path: appPath, version: appVersion } = findZcodeApp();
  const targetApp = customEndpoint?.trim().endsWith(".app")
    ? customEndpoint.trim()
    : appPath;
  const embeddedCli = resolveZcodeEmbeddedCli(targetApp);
  const cliProbe = embeddedCli ? probeZcodeCli(embeddedCli) : null;

  const diagnostics: Data = {
    appInstalled: targetApp !== null && existsSync(targetApp),
    appPath: targetApp ?? "",
    appVersion,
    embeddedCliFound: Boolean(embeddedCli),
    embeddedCliPath: embeddedCli ?? "",
  };

  if (!targetApp || !existsSync(targetApp)) {
    return {
      status: "unavailable",
      endpoint: customEndpoint?.trim() || "/Applications/ZCode.app",
      detail: "未检测到 ZCode.app",
      diagnostics,
    };
  }
  if (!embeddedCli) {
    return {
      status: "unavailable",
      endpoint: targetApp,
      detail: `检测到 ZCode.app (${appVersion || "未知版本"})，但缺少内置 zcode.cjs`,
      diagnostics,
    };
  }
  if (cliProbe && cliProbe.status !== "available") {
    return {
      status: "unavailable",
      endpoint: targetApp,
      detail: `ZCode.app ${appVersion || ""} · ${cliProbe.detail}`.trim(),
      diagnostics,
    };
  }
  return {
    status: "available",
    endpoint: targetApp,
    detail: `ZCode.app ${appVersion || "未知版本"} · 内置 CLI (${cliProbe?.detail || "已检测到"})`,
    diagnostics,
  };
}

export function buildZcodeCommandArgs(opts: {
  prompt: string;
  cwd?: string;
  readOnly?: boolean;
  sessionId?: string;
}): string[] {
  const args = ["-p", opts.prompt, "--no-color", "--surface", "desktop"];
  args.push("--mode", opts.readOnly ? "plan" : "edit");
  if (opts.cwd && opts.cwd.trim()) {
    args.push("--cwd", opts.cwd.trim());
  }
  if (opts.sessionId && opts.sessionId.trim()) {
    args.push("--resume", opts.sessionId.trim());
  }
  return args;
}

export function runZcodeTurn(opts: {
  endpoint: string;
  workspacePath?: string;
  prompt: string;
  systemPrompt?: string;
  readOnly?: boolean;
  sessionId?: string;
  signal: AbortSignal;
  timeoutMs?: number;
  onDelta?: (text: string) => void;
}): Promise<AgentRunResult> {
  const inv = resolveZcodeInvocation(opts.endpoint);
  if (!inv) {
    return Promise.resolve({
      ok: false,
      reply: "",
      error: `未找到 ZCode 可执行入口：${opts.endpoint}`,
    });
  }
  const combinedPrompt = opts.systemPrompt?.trim()
    ? `${opts.systemPrompt.trim()}\n\n${opts.prompt}`
    : opts.prompt;
  const cwd =
    opts.workspacePath && existsSync(opts.workspacePath)
      ? opts.workspacePath
      : undefined;
  const args = [
    ...inv.baseArgs,
    ...buildZcodeCommandArgs({
      prompt: combinedPrompt,
      cwd,
      readOnly: opts.readOnly,
      sessionId: opts.sessionId,
    }),
  ];

  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let detectedSessionId = opts.sessionId?.trim() || "";
    let settled = false;
    let timedOut = false;

    const child = spawn(inv.command, args, {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
      env: inv.envExtra ? { ...process.env, ...inv.envExtra } : process.env,
    });

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
      setTimeout(() => child.kill("SIGKILL"), 1500).unref();
    }, opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    timer.unref();

    const onAbort = () => {
      child.kill("SIGTERM");
      setTimeout(() => child.kill("SIGKILL"), 1000).unref();
    };
    opts.signal.addEventListener("abort", onAbort, { once: true });

    const finish = (result: AgentRunResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      opts.signal.removeEventListener("abort", onAbort);
      resolve(result);
    };

    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      stdout += chunk;
      const m = chunk.match(SESSION_ID_RE);
      if (m?.[1] && !detectedSessionId) detectedSessionId = m[1];
      opts.onDelta?.(chunk);
    });

    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk: string) => {
      stderr += chunk;
      const m = chunk.match(SESSION_ID_RE);
      if (m?.[1] && !detectedSessionId) detectedSessionId = m[1];
    });

    child.on("error", (err) => {
      finish({
        ok: false,
        reply: stdout.trim(),
        error: `启动 ZCode 失败：${err.message}`,
      });
    });

    child.on("close", (code) => {
      if (opts.signal.aborted) {
        return finish({ ok: false, reply: stdout.trim(), error: "任务已取消" });
      }
      if (timedOut) {
        return finish({ ok: false, reply: stdout.trim(), error: "ZCode 执行超时" });
      }
      const reply = stdout.trim();
      if (code === 0 && reply) {
        return finish({
          ok: true,
          reply,
          error: "",
          sessionId: detectedSessionId || undefined,
        });
      }
      const errDetail = stderr.trim().split("\n").slice(-5).join("\n");
      return finish({
        ok: false,
        reply,
        error: errDetail || (code === 0 ? "ZCode 未返回有效文本结果" : `ZCode 退出码 ${code}`),
      });
    });
  });
}

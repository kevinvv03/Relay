import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { AgentRunResult } from "./adapters/types.js";
import type { Data } from "./db.js";
import { findBinary, readPlistVersion } from "./nativeCodex.js";

const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000;
const SESSION_ID_RE = /\b(session-[a-zA-Z0-9_-]{4,})\b/;

export function findDeepseekApp(): { path: string | null; version: string } {
  for (const candidate of [
    "/Applications/DeepSeek Harness.app",
    join(homedir(), "Applications/DeepSeek Harness.app"),
  ]) {
    if (existsSync(candidate)) {
      return { path: candidate, version: readPlistVersion(candidate) };
    }
  }
  return { path: null, version: "" };
}

export function resolveDeepseekEmbeddedCli(appPath: string | null): string | null {
  if (!appPath) return null;
  const launcher = join(appPath, "Contents/Resources/runtime/cli/bin/dsh");
  return existsSync(launcher) ? launcher : null;
}

export function resolveDeepseekBinary(endpoint: string): string | null {
  const target = endpoint.trim();
  if (!target) return null;
  if (target.endsWith(".app")) {
    return resolveDeepseekEmbeddedCli(target);
  }
  if (existsSync(target)) return target;
  return findBinary(target);
}

export function probeDeepseekCli(endpoint: string): { status: string; detail: string } {
  const bin = resolveDeepseekBinary(endpoint);
  if (!bin) {
    return { status: "unavailable", detail: `未找到 DeepSeek Harness CLI（dsh）：${endpoint}` };
  }
  const res = spawnSync(bin, ["--version"], {
    stdio: ["ignore", "pipe", "pipe"],
    encoding: "utf8",
    timeout: 8000,
  });
  const line = (res.stdout || res.stderr || "dsh").trim().split("\n")[0] ?? "dsh";
  if (res.status !== 0) {
    return { status: "unavailable", detail: `无法运行：${line}` };
  }
  return { status: "available", detail: `dsh ${line} · 已就绪` };
}

export function inspectDeepseekDesktop(customEndpoint?: string): Data {
  const { path: appPath, version: appVersion } = findDeepseekApp();
  const targetApp = customEndpoint?.trim().endsWith(".app")
    ? customEndpoint.trim()
    : appPath;
  const embeddedCli = resolveDeepseekEmbeddedCli(targetApp);
  const cliProbe = embeddedCli ? probeDeepseekCli(embeddedCli) : null;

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
      endpoint: customEndpoint?.trim() || "/Applications/DeepSeek Harness.app",
      detail: "未检测到 DeepSeek Harness.app",
      diagnostics,
    };
  }
  if (!embeddedCli) {
    return {
      status: "unavailable",
      endpoint: targetApp,
      detail: `检测到 DeepSeek Harness.app (${appVersion || "未知版本"})，但缺少内置 dsh`,
      diagnostics,
    };
  }
  if (cliProbe && cliProbe.status !== "available") {
    return {
      status: "unavailable",
      endpoint: targetApp,
      detail: `DeepSeek Harness ${appVersion || ""} · ${cliProbe.detail}`.trim(),
      diagnostics,
    };
  }
  return {
    status: "available",
    endpoint: targetApp,
    detail: `DeepSeek Harness ${appVersion || "未知版本"} · 内置 CLI (${cliProbe?.detail || "已检测到"})`,
    diagnostics,
  };
}

export function buildDeepseekHeadlessArgs(opts: {
  sessionId?: string;
  useStdin?: boolean;
  prompt?: string;
}): string[] {
  const args = ["headless"];
  if (opts.sessionId && opts.sessionId.trim()) {
    args.push("--session-id", opts.sessionId.trim());
  }
  if (opts.useStdin) {
    args.push("-");
  } else if (opts.prompt) {
    args.push(opts.prompt);
  }
  return args;
}

export function runDeepseekTurn(opts: {
  endpoint: string;
  workspacePath?: string;
  prompt: string;
  systemPrompt?: string;
  sessionId?: string;
  signal: AbortSignal;
  timeoutMs?: number;
  onDelta?: (text: string) => void;
}): Promise<AgentRunResult> {
  const bin = resolveDeepseekBinary(opts.endpoint);
  if (!bin) {
    return Promise.resolve({
      ok: false,
      reply: "",
      error: `未找到 DeepSeek Harness CLI（dsh）：${opts.endpoint}`,
    });
  }
  const combinedPrompt = opts.systemPrompt?.trim()
    ? `${opts.systemPrompt.trim()}\n\n${opts.prompt}`
    : opts.prompt;
  const cwd =
    opts.workspacePath && existsSync(opts.workspacePath)
      ? opts.workspacePath
      : undefined;
  const args = buildDeepseekHeadlessArgs({
    sessionId: opts.sessionId,
    useStdin: true,
  });

  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let detectedSessionId = opts.sessionId?.trim() || "";
    let settled = false;
    let timedOut = false;

    const child = spawn(bin, args, {
      cwd,
      stdio: ["pipe", "pipe", "pipe"],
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
        error: `启动 DeepSeek Harness 失败：${err.message}`,
      });
    });

    child.on("close", (code) => {
      if (opts.signal.aborted) {
        return finish({ ok: false, reply: stdout.trim(), error: "任务已取消" });
      }
      if (timedOut) {
        return finish({ ok: false, reply: stdout.trim(), error: "DeepSeek Harness 执行超时" });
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
        error:
          errDetail ||
          (code === 0
            ? "DeepSeek Harness 未返回有效文本结果"
            : `DeepSeek Harness 退出码 ${code}`),
      });
    });

    child.stdin?.on("error", () => undefined);
    child.stdin?.end(combinedPrompt, "utf8");
  });
}

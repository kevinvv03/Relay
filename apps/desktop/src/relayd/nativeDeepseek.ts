import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { accessSync, constants, existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import type { AgentRunResult } from "./adapters/types.js";
import type { Data } from "./db.js";
import { findBinary, readPlistVersion } from "./nativeCodex.js";

const DEFAULT_IDLE_TIMEOUT_MS = 180_000;
const DEFAULT_MAX_TIMEOUT_MS = 900_000;
const MAX_STREAM_BUFFER_BYTES = 2 * 1024 * 1024;
const SAFE_DSH_SESSION_RE = /^session-[A-Za-z0-9_-]{4,128}$/;
// Only match explicit session header lines to avoid poisoning sessionId from prose/code.
const EXPLICIT_SESSION_LINE_RE =
  /(?:^|\n)\s*(?:session[_\s-]?id|resumed\s+session)\s*[:=]\s*(session-[A-Za-z0-9_-]{4,128})\b/im;

function appendTail(current: string, chunk: string, limit = MAX_STREAM_BUFFER_BYTES): string {
  const next = current + chunk;
  return next.length > limit ? next.slice(next.length - limit) : next;
}

function buildSanitizedEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  // Never leak relayd's own ELECTRON_RUN_AS_NODE=1 into external dsh launcher.
  delete env.ELECTRON_RUN_AS_NODE;
  const rawNoProxy = env.NO_PROXY || env.no_proxy || "";
  const entries = rawNoProxy
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  for (const host of ["127.0.0.1", "localhost"]) {
    if (!entries.includes(host)) entries.push(host);
  }
  const noProxy = entries.join(",");
  env.NO_PROXY = noProxy;
  env.no_proxy = noProxy;
  return env;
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

function isExecutableFile(filePath: string): boolean {
  try {
    const st = statSync(filePath);
    if (!st.isFile()) return false;
    accessSync(filePath, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function extractDeepseekSessionId(output: string): string {
  const m = output.match(EXPLICIT_SESSION_LINE_RE);
  return m?.[1] && SAFE_DSH_SESSION_RE.test(m[1]) ? m[1] : "";
}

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
  const clean = appPath.replace(/\/+$/, "");
  const launcher = join(clean, "Contents/Resources/runtime/cli/bin/dsh");
  return isExecutableFile(launcher) ? launcher : null;
}

export function resolveDeepseekBinary(endpoint: string): string | null {
  const target = endpoint.trim().replace(/\/+$/, "");
  if (!target || target.startsWith("-")) return null;
  if (target.endsWith(".app")) {
    return resolveDeepseekEmbeddedCli(target);
  }
  if (isAbsolute(target)) {
    return isExecutableFile(target) ? target : null;
  }
  const found = findBinary(target);
  return found && isExecutableFile(found) ? found : null;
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
    env: buildSanitizedEnv(),
  });
  if (res.error) {
    return { status: "unavailable", detail: `无法运行：${res.error.message}` };
  }
  const line = (res.stdout || res.stderr || "").trim().split("\n")[0] ?? "";
  if (res.status !== 0) {
    return { status: "unavailable", detail: `无法运行：${line || `退出码 ${res.status}`}` };
  }
  return {
    status: "available",
    detail: `dsh ${line || "unknown"} · 已检测到，尚未调用模型`,
  };
}

export function inspectDeepseekDesktop(customEndpoint?: string): Data {
  const customClean = customEndpoint?.trim().replace(/\/+$/, "") ?? "";
  const { path: appPath, version: defaultVersion } = findDeepseekApp();
  const targetApp = customClean.endsWith(".app") ? customClean : appPath;
  const appVersion =
    targetApp && targetApp === appPath
      ? defaultVersion
      : targetApp && existsSync(targetApp)
        ? readPlistVersion(targetApp)
        : "";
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
      endpoint: customClean || "/Applications/DeepSeek Harness.app",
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
  if (opts.sessionId && SAFE_DSH_SESSION_RE.test(opts.sessionId.trim())) {
    args.push("--session-id", opts.sessionId.trim());
  }
  if (opts.useStdin) {
    args.push("-");
  } else if (opts.prompt) {
    args.push("--", opts.prompt);
  }
  return args;
}

// The official headless profile disables these services. Only the host reads
// credentials. This one-process overlay contains switches, never account data.
const MANAGED_AUTH = ["credentials", "authorization", "deepseek-account"].map(
  id => ({ id, disabled: false }),
);

export async function runDeepseekTurn(opts: {
  useHarnessAuth?: boolean;
  endpoint: string;
  workspacePath?: string;
  prompt: string;
  systemPrompt?: string;
  sessionId?: string;
  signal: AbortSignal;
  idleTimeoutMs?: number;
  maxTimeoutMs?: number;
  timeoutMs?: number;
  onSpawn?: (proc: ChildProcess | undefined) => void;
  onDelta?: (text: string) => void;
}): Promise<AgentRunResult> {
  if (opts.signal.aborted) {
    return Promise.resolve({ ok: false, reply: "", error: "任务已取消" });
  }
  const bin = resolveDeepseekBinary(opts.endpoint);
  if (!bin) {
    return Promise.resolve({
      ok: false,
      reply: "",
      error: `未找到合法的 DeepSeek Harness CLI（dsh）：${opts.endpoint}`,
    });
  }
  const combinedPrompt = opts.systemPrompt?.trim()
    ? `${opts.systemPrompt.trim()}\n\n${opts.prompt}`
    : opts.prompt;
  const cwd =
    opts.workspacePath && existsSync(opts.workspacePath)
      ? opts.workspacePath
      : undefined;
  const safeSession =
    opts.sessionId && SAFE_DSH_SESSION_RE.test(opts.sessionId.trim())
      ? opts.sessionId.trim()
      : "";
  const args = buildDeepseekHeadlessArgs({
    sessionId: safeSession || undefined,
    useStdin: true,
  });

  const idleMs = opts.idleTimeoutMs ?? opts.timeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
  const maxMs = opts.maxTimeoutMs ?? Math.max(idleMs, DEFAULT_MAX_TIMEOUT_MS);

  const runHeadless = () => new Promise<AgentRunResult>((resolvePromise) => {
    let stdout = "";
    let stderr = "";
    let settled = false;
    let timedOutReason = "";
    let killTimer: ReturnType<typeof setTimeout> | undefined;

    const child = spawn(bin, args, {
      cwd,
      detached: true,
      stdio: ["pipe", "pipe", "pipe"],
      env: buildSanitizedEnv(),
    });
    opts.onSpawn?.(child);

    const scheduleKill = (reason?: string) => {
      if (reason && !timedOutReason) timedOutReason = reason;
      killProcessGroup(child, "SIGTERM");
      if (!killTimer) {
        killTimer = setTimeout(() => {
          killProcessGroup(child, "SIGKILL");
        }, 1500);
        killTimer.unref();
      }
    };

    let idleTimer: ReturnType<typeof setTimeout> | undefined;
    const resetIdleTimer = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        scheduleKill(`DeepSeek Harness 空闲超过 ${Math.round(idleMs / 1000)} 秒无输出，已终止`);
      }, idleMs);
      idleTimer.unref();
    };
    resetIdleTimer();

    const maxTimer = setTimeout(() => {
      scheduleKill(
        `DeepSeek Harness 执行超过总时长上限 ${Math.round(maxMs / 1000)} 秒，已终止`,
      );
    }, maxMs);
    maxTimer.unref();

    const onAbort = () => scheduleKill();
    opts.signal.addEventListener("abort", onAbort, { once: true });

    const finish = (result: AgentRunResult) => {
      if (settled) return;
      settled = true;
      if (idleTimer) clearTimeout(idleTimer);
      clearTimeout(maxTimer);
      if (killTimer) clearTimeout(killTimer);
      opts.signal.removeEventListener("abort", onAbort);
      opts.onSpawn?.(undefined);
      resolvePromise(result);
    };

    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      resetIdleTimer();
      stdout = appendTail(stdout, chunk);
      // Pass cumulative stdout to match chat.ts / direct.ts replacement delta contract.
      opts.onDelta?.(stdout);
    });

    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk: string) => {
      resetIdleTimer();
      stderr = appendTail(stderr, chunk);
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
      if (timedOutReason) {
        return finish({ ok: false, reply: stdout.trim(), error: timedOutReason });
      }
      const reply = stdout.trim();
      const detectedSession =
        extractDeepseekSessionId(stderr) || extractDeepseekSessionId(stdout);
      if (code === 0 && reply) {
        return finish({
          ok: true,
          reply,
          error: "",
          sessionId: detectedSession || safeSession || undefined,
        });
      }
      if (stderr.includes("MISSING_CREDENTIAL")) {
        return finish({ok:false,reply,error:"DeepSeek Harness 缺少模型凭据，请在 Relay 的 Agent 连接中检查 headless 授权。"});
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

  const overlay = opts.useHarnessAuth ? mkdtempSync(join(tmpdir(), "relay-dsh-")) : undefined;
  try {
    if (overlay) {
      const file = join(overlay, "auth.yml");
      writeFileSync(file, JSON.stringify(MANAGED_AUTH), { mode: 0o600, flag: "wx" });
      args.splice(1, 0, "--patch", file);
    }
    return await runHeadless();
  } finally {
    if (overlay) rmSync(overlay, { recursive: true, force: true });
  }
}
